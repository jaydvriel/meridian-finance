import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileSpreadsheet, Printer } from 'lucide-react';
import type { CanadianTaxSummaryResponse, DashboardAccountSummary } from '@shared/types/api';
import type { ProvinceCode } from '@shared/types/finance';
import { estimateAnnualIncomeTax } from '@shared/analytics/payrollTax';
import { api } from '../api/client';
import { EmptyState, MoneyText, StatusBadge } from './ui';
import { formatCurrency, formatDate, formatNumber } from '../utils/format';
import {
  buildAccountsHref,
  buildPlannerHref,
  buildSettingsHref,
  buildStocksHref,
} from '../utils/navigation';

export type TaxActivityJumpType = 'buy' | 'sell' | 'dividend' | 'interest';

export interface CanadianTaxCardProps {
  workspace: string;
  refreshKey?: number;
  province?: ProvinceCode;
  investmentAccounts?: DashboardAccountSummary[];
  taxYear?: number;
  onTaxYearChange?: (year: number) => void;
  onJumpToActivity?: (opts: {
    type?: TaxActivityJumpType;
    search?: string;
    accountId?: string;
  }) => void;
}

export function CanadianTaxCard({
  workspace,
  refreshKey = 0,
  province,
  investmentAccounts,
  taxYear: controlledTaxYear,
  onTaxYearChange,
  onJumpToActivity,
}: CanadianTaxCardProps) {
  const [internalYear, setInternalYear] = useState<number>(
    controlledTaxYear ?? new Date().getFullYear(),
  );
  const selectedYear = controlledTaxYear ?? internalYear;

  const [summary, setSummary] = useState<CanadianTaxSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const activeProvince: ProvinceCode = province ?? 'QC';
  const prevProvinceRef = useRef<ProvinceCode>(activeProvince);
  const [provinceSyncing, setProvinceSyncing] = useState(false);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    if (prevProvinceRef.current !== activeProvince) {
      prevProvinceRef.current = activeProvince;
      if (!prefersReducedMotion) {
        setProvinceSyncing(true);
        const t = window.setTimeout(() => setProvinceSyncing(false), 720);
        return () => window.clearTimeout(t);
      }
    }
    return undefined;
  }, [activeProvince, prefersReducedMotion]);

  const provinceTaxContext = useMemo(
    () => estimateAnnualIncomeTax(90_000, activeProvince),
    [activeProvince],
  );
  const isQuebec = activeProvince === 'QC';

  useEffect(() => {
    if (controlledTaxYear !== undefined) {
      setInternalYear(controlledTaxYear);
    }
  }, [controlledTaxYear]);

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
  }, [loadSummary, selectedYear, workspace, refreshKey]);

  const accountMap = useMemo(
    () => new Map((investmentAccounts ?? []).map((a) => [a.id, a])),
    [investmentAccounts],
  );

  const handleYearChange = (nextYear: number) => {
    setInternalYear(nextYear);
    onTaxYearChange?.(nextYear);
  };

  return (
    <section
      id="canadian-tax-card"
      className="card canadian-tax-card"
      aria-labelledby="canadian-tax-heading"
    >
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
            onChange={(e) => handleYearChange(Number(e.target.value))}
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
        <div
          className="no-print"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '8px 12px',
            borderRadius: 'var(--radius-md)',
            border: `1px solid ${
              provinceSyncing ? 'var(--accent-primary)' : 'var(--border-hairline)'
            }`,
            backgroundColor: provinceSyncing
              ? 'color-mix(in srgb, var(--accent-primary) 6%, var(--bg-subtle))'
              : 'var(--bg-subtle)',
            transition: prefersReducedMotion
              ? 'none'
              : 'border-color 280ms ease, background-color 280ms ease',
          }}
        >
          <div className="row-sm row-wrap" style={{ alignItems: 'center', gap: 8 }}>
            <StatusBadge
              tone={provinceSyncing ? 'positive' : 'benchmark'}
              dot={provinceSyncing}
              to={buildSettingsHref({ section: 'preferences' })}
              label={`Province: ${activeProvince}`}
              title="Change default tax & pension province in Settings"
            />
            <StatusBadge
              tone="neutral"
              label={isQuebec ? 'QPP (RRQ) · + QPIP' : 'CPP · EI'}
              title={
                isQuebec
                  ? 'Quebec Pension Plan (RRQ) & QPIP statutory mode'
                  : 'Canada Pension Plan (CPP) & EI statutory mode'
              }
            />
            <span
              className="field-hint tabular-nums"
              style={{
                margin: 0,
                transition: prefersReducedMotion ? 'none' : 'opacity 220ms ease',
              }}
            >
              2026 Marginal @ $90k:{' '}
              <strong style={{ color: 'var(--text-primary)' }}>
                {provinceTaxContext.marginalRatePct.toFixed(1)}%
              </strong>{' '}
              (Eff. {provinceTaxContext.effectiveRatePct.toFixed(1)}%)
            </span>
          </div>
          <Link
            to={buildSettingsHref({ section: 'preferences' })}
            className="inline-jump-link"
            style={{ fontSize: '0.78rem' }}
          >
            Switch Province ↗
          </Link>
        </div>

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
              <div
                className="tax-kpi-box tax-kpi-box--interactive"
                role="button"
                tabIndex={0}
                onClick={() => onJumpToActivity?.({ type: 'sell' })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onJumpToActivity?.({ type: 'sell' });
                  }
                }}
                title="View realized sell activities in Activity Log"
              >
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

              <Link
                to={buildPlannerHref({ phase: 'post-retirement' })}
                className="tax-kpi-box tax-kpi-box--interactive tax-kpi-box--link"
                title="Model retirement tax brackets in Planning Lab"
              >
                <div className="micro-label">Taxable Gain (50% incl.)</div>
                <div className="tabular-nums tax-kpi-val">
                  <MoneyText amount={summary.taxableCapitalGainCad} />
                </div>
                <div className="field-hint tabular-nums">
                  CRA {Math.round(summary.inclusionRate * 100)}% incl. · {activeProvince}{' '}
                  {provinceTaxContext.marginalRatePct.toFixed(1)}% marginal in Planner ↗
                </div>
              </Link>

              <div
                className="tax-kpi-box tax-kpi-box--interactive"
                role="button"
                tabIndex={0}
                onClick={() => onJumpToActivity?.({ type: 'dividend' })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onJumpToActivity?.({ type: 'dividend' });
                  }
                }}
                title="View dividend distributions in Activity Log"
              >
                <div className="micro-label">Taxable Dividends (T5)</div>
                <div className="tabular-nums tax-kpi-val">
                  <MoneyText amount={summary.taxableDividendsCad} />
                </div>
                <div className="field-hint tabular-nums">
                  Foreign (USD): <MoneyText amount={summary.foreignUsdDividendsCad} />
                </div>
              </div>

              <div
                className="tax-kpi-box tax-kpi-box--interactive"
                role="button"
                tabIndex={0}
                onClick={() => onJumpToActivity?.({ type: 'interest' })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onJumpToActivity?.({ type: 'interest' });
                  }
                }}
                title="View interest entries in Activity Log"
              >
                <div className="micro-label">Taxable Interest</div>
                <div className="tabular-nums tax-kpi-val">
                  <MoneyText amount={summary.taxableInterestCad} />
                </div>
                <div className="field-hint tabular-nums">
                  <button
                    type="button"
                    className="tax-sub-link"
                    data-no-blur-gate="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      onJumpToActivity?.({ type: 'dividend' });
                    }}
                    title="Inspect sheltered distributions in Activity Log"
                  >
                    Sheltered excluded: {formatCurrency(summary.registeredIncomeExcludedCad, 'CAD')} ↗
                  </button>
                </div>
              </div>
            </div>

            {summary.nonRegisteredAccountCount === 0 ? (
              <EmptyState
                compact
                icon={<FileSpreadsheet size={18} />}
                title="No non-registered accounts"
                description="Dividends and gains inside TFSA, RRSP, FHSA, and RESP accounts are tax-sheltered and excluded from T5/T5008 reporting."
                action={
                  <Link
                    to={buildAccountsHref({ tab: 'accounts' })}
                    className="btn btn-secondary btn-sm"
                  >
                    Manage Accounts
                  </Link>
                }
                secondaryAction={
                  <Link
                    to={buildAccountsHref({ tab: 'import' })}
                    className="btn btn-ghost btn-sm"
                  >
                    Import Statement
                  </Link>
                }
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
                            <tr
                              key={g.id}
                              className="tax-row-clickable"
                              onClick={() =>
                                onJumpToActivity?.({
                                  type: 'sell',
                                  search: g.symbol,
                                  accountId: g.accountId,
                                })
                              }
                              title={`View ${g.symbol} sell activity`}
                            >
                              <td>{formatDate(g.date, 'medium')}</td>
                              <td>
                                <Link
                                  to={buildStocksHref({ symbol: g.symbol })}
                                  className="holding-ticker holding-ticker-link"
                                  onClick={(e) => e.stopPropagation()}
                                  title={`Open ${g.symbol} in Stocks`}
                                >
                                  {g.symbol}
                                </Link>
                              </td>
                              <td>
                                {g.accountId ? (
                                  <Link
                                    to={buildAccountsHref({ accountId: g.accountId })}
                                    className="tax-account-link"
                                    onClick={(e) => e.stopPropagation()}
                                    title={`Open ${g.accountName} in Accounts`}
                                  >
                                    {g.accountName}
                                  </Link>
                                ) : (
                                  g.accountName
                                )}
                              </td>
                              <td className="text-right tabular-nums">
                                {formatNumber(g.quantity, g.quantity % 1 === 0 ? 0 : 4)}
                              </td>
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
                          {summary.incomeEntries.map((entry) => {
                            const isTicker =
                              entry.symbol !== 'INTEREST' && entry.symbol !== 'OTHER';
                            return (
                              <tr
                                key={`${entry.incomeType}-${entry.symbol}-${entry.currency}`}
                                className="tax-row-clickable"
                                onClick={() =>
                                  onJumpToActivity?.({
                                    type: entry.incomeType,
                                    search: isTicker ? entry.symbol : undefined,
                                    accountId:
                                      entry.accountIds && entry.accountIds.length === 1
                                        ? entry.accountIds[0]
                                        : undefined,
                                  })
                                }
                                title={`View ${entry.symbol} ${entry.incomeType} activity`}
                              >
                                <td>
                                  {isTicker ? (
                                    <Link
                                      to={buildStocksHref({ symbol: entry.symbol })}
                                      className="holding-ticker holding-ticker-link"
                                      onClick={(e) => e.stopPropagation()}
                                      title={`Open ${entry.symbol} in Stocks`}
                                    >
                                      {entry.symbol}
                                    </Link>
                                  ) : (
                                    <strong>{entry.symbol}</strong>
                                  )}{' '}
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
                            );
                          })}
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
                            <th>Accounts</th>
                            <th className="text-right">Shares</th>
                            <th className="text-right">ACB / Share (CAD)</th>
                            <th className="text-right">Total ACB (CAD)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {summary.acbPositions.map((pos) => (
                            <tr
                              key={pos.symbol}
                              className="tax-row-clickable"
                              onClick={() =>
                                onJumpToActivity?.({
                                  type: 'buy',
                                  search: pos.symbol,
                                  accountId:
                                    pos.accountIds && pos.accountIds.length === 1
                                      ? pos.accountIds[0]
                                      : undefined,
                                })
                              }
                              title={`View ${pos.symbol} buy activity in Activity Log`}
                            >
                              <td>
                                <Link
                                  to={buildStocksHref({ symbol: pos.symbol })}
                                  className="holding-ticker holding-ticker-link"
                                  onClick={(e) => e.stopPropagation()}
                                  title={`Open ${pos.symbol} in Stocks`}
                                >
                                  {pos.symbol}
                                </Link>
                              </td>
                              <td>
                                <div className="tax-acb-accounts">
                                  {pos.accountIds && pos.accountIds.length > 0 ? (
                                    pos.accountIds.map((accId) => {
                                      const acc = accountMap.get(accId);
                                      const label =
                                        acc?.name ??
                                        (pos.accountIds!.length === 1 && pos.accountNames.length === 1
                                          ? pos.accountNames[0]
                                          : 'Account');
                                      return (
                                        <Link
                                          key={accId}
                                          to={buildAccountsHref({ accountId: accId })}
                                          className="inline-jump-link"
                                          onClick={(e) => e.stopPropagation()}
                                          title={`Open ${label} in Accounts`}
                                        >
                                          {label}
                                        </Link>
                                      );
                                    })
                                  ) : (
                                    <span className="text-secondary" style={{ fontSize: '0.8125rem' }}>
                                      {pos.accountNames.join(', ') || 'Non-Registered'}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="text-right tabular-nums">
                                {formatNumber(pos.shares, pos.shares % 1 === 0 ? 0 : 4)}
                              </td>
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
              Estimate only (USD converted at{' '}
              <Link
                to={buildSettingsHref({ section: 'fx' })}
                className="inline-jump-link"
                title="Adjust FX rate in Settings"
              >
                {summary.fxRate.toFixed(3)} CAD/USD ↗
              </Link>
              ). Verify against official T5008/T5 brokerage slips before filing with the CRA.
            </p>
          </>
        ) : null}
      </div>
    </section>
  );
}
