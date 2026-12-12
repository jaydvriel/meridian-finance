import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CreditCard, Landmark, RefreshCw } from 'lucide-react';
import type { DashboardAccountSummary } from '@shared/types/api';
import type { Transaction } from '@shared/types/finance';
import { api, ApiError } from '../api/client';
import { EmptyState, KpiCard, MoneyText, StatusBadge } from '../components/ui';
import { useApp } from '../context/AppContext';
import { formatDate, formatPct } from '../utils/format';

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function subtypeLabel(subtype: DashboardAccountSummary['subtype']): string {
  switch (subtype) {
    case 'chequing':
      return 'Chequing';
    case 'savings':
      return 'Savings / HISA';
    case 'credit_card':
      return 'Credit Card';
    case 'loc':
      return 'Line of Credit';
    default:
      return subtype.replace(/_/g, ' ');
  }
}

export function BankingPage() {
  const { workspace, refreshKey, notify } = useApp();
  const [accounts, setAccounts] = useState<DashboardAccountSummary[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadData = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setLoading(true);
      setRefreshing(true);
      try {
        const [accRes, txRes] = await Promise.all([
          api.accounts.list(workspace),
          api.transactions.list({ includeTransfers: false, limit: 15, offset: 0 }),
        ]);
        setAccounts(accRes.accounts);
        setTransactions(txRes.transactions);
      } catch (err) {
        notify(err instanceof ApiError ? err.message : 'Unable to load banking data', 'error');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [notify, workspace],
  );

  useEffect(() => {
    void loadData(accounts.length === 0);
  }, [loadData, refreshKey, workspace]); // eslint-disable-line react-hooks/exhaustive-deps

  const { cashAccounts, creditAccounts, accountsById, stats } = useMemo(() => {
    const visible = accounts.filter((a) => !a.isHidden);
    const cash = visible.filter((a) => a.accountClass === 'banking');
    const credit = visible.filter((a) => a.accountClass === 'credit');
    const byId = new Map<string, DashboardAccountSummary>();
    for (const a of accounts) byId.set(a.id, a);

    const totalCashCad = round2(cash.reduce((s, a) => s + a.totalValueCad, 0));
    const totalCreditOwedCad = round2(credit.reduce((s, a) => s + Math.abs(a.totalValueCad), 0));
    const totalCreditLimitCad = round2(
      credit.reduce((s, a) => s + Math.max(0, a.creditLimit ?? 0), 0),
    );
    const availableCreditCad = round2(Math.max(0, totalCreditLimitCad - totalCreditOwedCad));
    const netLiquidCad = round2(totalCashCad - totalCreditOwedCad);

    return {
      cashAccounts: cash,
      creditAccounts: credit,
      accountsById: byId,
      stats: {
        totalCashCad,
        totalCreditOwedCad,
        totalCreditLimitCad,
        availableCreditCad,
        netLiquidCad,
      },
    };
  }, [accounts]);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-header-copy">
          <h1 className="page-title">Banking</h1>
          <p className="page-subtitle">
            Chequing, savings, credit cards, available credit, and recent everyday activity.
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={refreshing}
            onClick={() => void loadData(false)}
          >
            <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
            <span>Refresh</span>
          </button>
          <Link to="/accounts?tab=sync" className="btn btn-primary btn-sm">
            <span>Manage Sync</span>
            <ArrowRight size={14} />
          </Link>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid-4" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 'var(--space-4)' }}>
        <KpiCard
          label="Total Cash (CAD)"
          value={<MoneyText amount={stats.totalCashCad} currency="CAD" />}
          subtitle={`${cashAccounts.length} chequing & savings account${cashAccounts.length === 1 ? '' : 's'}`}
        />
        <KpiCard
          label="Credit Card Balance (CAD)"
          value={<MoneyText amount={stats.totalCreditOwedCad} currency="CAD" />}
          subtitle={`${creditAccounts.length} credit account${creditAccounts.length === 1 ? '' : 's'}`}
        />
        <KpiCard
          label="Available Credit (CAD)"
          value={<MoneyText amount={stats.availableCreditCad} currency="CAD" />}
          subtitle={
            stats.totalCreditLimitCad > 0
              ? `${formatPct((stats.totalCreditOwedCad / stats.totalCreditLimitCad) * 100, false, 1)} utilized`
              : 'No credit limit recorded'
          }
        />
        <KpiCard
          label="Net Liquid Position (CAD)"
          value={<MoneyText amount={stats.netLiquidCad} currency="CAD" signed colorize />}
          subtitle="Cash minus credit balances"
        />
      </div>

      {loading ? (
        <div className="card">
          <div className="card-body text-muted">Loading banking accounts…</div>
        </div>
      ) : (
        <>
          {/* Chequing & Savings */}
          <section className="card">
            <div className="card-header row-between">
              <div>
                <h2 className="card-title">Chequing &amp; Savings</h2>
                <p className="card-subtitle">Everyday cash and high-interest savings accounts</p>
              </div>
              <Link to="/accounts" className="btn btn-ghost btn-sm">
                Edit in Accounts &amp; Sync
              </Link>
            </div>
            <div className="card-body">
              {cashAccounts.length === 0 ? (
                <EmptyState
                  compact
                  title="No banking accounts yet"
                  description="Connect your bank or add a chequing/savings account in Accounts & Sync."
                  action={
                    <Link to="/accounts?tab=sync" className="btn btn-primary btn-sm">
                      Connect Bank
                    </Link>
                  }
                />
              ) : (
                <div className="stack-sm">
                  {cashAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="row-between row-wrap"
                      style={{
                        padding: '12px 14px',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-subtle)',
                        border: '1px solid var(--border-hairline)',
                        gap: 'var(--space-3)',
                      }}
                    >
                      <div className="row-sm">
                        <Landmark size={18} className="text-muted" />
                        <div>
                          <div style={{ fontWeight: 600 }}>
                            {acc.name}{' '}
                            {acc.mask ? (
                              <span className="text-muted" style={{ fontWeight: 400 }}>
                                ••{acc.mask}
                              </span>
                            ) : null}
                          </div>
                          <div className="text-muted" style={{ fontSize: '0.8rem' }}>
                            {acc.institution} · {subtypeLabel(acc.subtype)}
                            {acc.apr !== null ? ` · Yield ${formatPct(acc.apr, false, 2)}` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="row-sm" style={{ gap: 'var(--space-4)' }}>
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontWeight: 600, fontSize: '1rem' }}>
                            <MoneyText amount={acc.balance} currency={acc.currency} />
                          </div>
                          {acc.currency !== 'CAD' ? (
                            <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                              <MoneyText amount={acc.totalValueCad} currency="CAD" />
                            </div>
                          ) : null}
                        </div>
                        <Link
                          to={`/transactions?accountId=${encodeURIComponent(acc.id)}`}
                          className="btn btn-secondary btn-sm"
                        >
                          Activity
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Credit Cards & Lines of Credit */}
          <section className="card">
            <div className="card-header row-between">
              <div>
                <h2 className="card-title">Credit Cards &amp; Lines of Credit</h2>
                <p className="card-subtitle">Balances, credit limits, and utilization</p>
              </div>
            </div>
            <div className="card-body">
              {creditAccounts.length === 0 ? (
                <EmptyState
                  compact
                  title="No credit accounts yet"
                  description="Credit cards synced via Plaid or added manually will appear here."
                />
              ) : (
                <div className="stack-sm">
                  {creditAccounts.map((acc) => {
                    const owed = Math.abs(acc.balance);
                    const limit = acc.creditLimit ?? 0;
                    const utilPct = limit > 0 ? Math.min(100, (owed / limit) * 100) : null;
                    return (
                      <div
                        key={acc.id}
                        className="stack-sm"
                        style={{
                          padding: '12px 14px',
                          borderRadius: 'var(--radius-md)',
                          background: 'var(--bg-subtle)',
                          border: '1px solid var(--border-hairline)',
                        }}
                      >
                        <div className="row-between row-wrap" style={{ gap: 'var(--space-3)' }}>
                          <div className="row-sm">
                            <CreditCard size={18} className="text-muted" />
                            <div>
                              <div style={{ fontWeight: 600 }}>
                                {acc.name}{' '}
                                {acc.mask ? (
                                  <span className="text-muted" style={{ fontWeight: 400 }}>
                                    ••{acc.mask}
                                  </span>
                                ) : null}
                              </div>
                              <div className="text-muted" style={{ fontSize: '0.8rem' }}>
                                {acc.institution} · {subtypeLabel(acc.subtype)}
                                {acc.apr !== null ? ` · APR ${formatPct(acc.apr, false, 2)}` : ''}
                              </div>
                            </div>
                          </div>
                          <div className="row-sm" style={{ gap: 'var(--space-4)' }}>
                            <div style={{ textAlign: 'right' }}>
                              <div style={{ fontWeight: 600, fontSize: '1rem' }}>
                                <MoneyText amount={owed} currency={acc.currency} />
                              </div>
                              {limit > 0 ? (
                                <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                                  Limit <MoneyText amount={limit} currency={acc.currency} />
                                </div>
                              ) : null}
                            </div>
                            <Link
                              to={`/transactions?accountId=${encodeURIComponent(acc.id)}`}
                              className="btn btn-secondary btn-sm"
                            >
                              Activity
                            </Link>
                          </div>
                        </div>

                        {utilPct !== null ? (
                          <div className="stack-xs">
                            <div
                              style={{
                                height: 6,
                                borderRadius: 999,
                                background: 'var(--border-hairline)',
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  width: `${utilPct}%`,
                                  height: '100%',
                                  background:
                                    utilPct >= 70
                                      ? 'var(--negative)'
                                      : utilPct >= 30
                                        ? 'var(--warning)'
                                        : 'var(--accent-primary)',
                                }}
                              />
                            </div>
                            <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                              {formatPct(utilPct, false, 1)} used
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Recent Banking Activity */}
          <section className="card">
            <div className="card-header row-between">
              <div>
                <h2 className="card-title">Recent Activity</h2>
                <p className="card-subtitle">Latest non-transfer income and spending</p>
              </div>
              <Link to="/transactions" className="btn btn-ghost btn-sm">
                View All Transactions
              </Link>
            </div>
            <div className="card-body">
              {transactions.length === 0 ? (
                <EmptyState
                  compact
                  title="No recent transactions"
                  description="Transactions appear here after syncing your bank or importing a statement."
                />
              ) : (
                <div className="stack-sm">
                  {transactions.slice(0, 10).map((tx) => {
                    const acc = accountsById.get(tx.accountId);
                    return (
                      <div
                        key={tx.id}
                        className="row-between"
                        style={{
                          padding: '8px 0',
                          borderBottom: '1px solid var(--border-hairline)',
                          gap: 'var(--space-3)',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {tx.merchant || tx.description}
                          </div>
                          <div className="text-muted" style={{ fontSize: '0.78rem' }}>
                            {formatDate(tx.date, 'short')}
                            {acc ? ` · ${acc.name}` : ''}
                            {tx.category ? ` · ${tx.category}` : ''}
                          </div>
                        </div>
                        <div className="row-sm" style={{ flexShrink: 0 }}>
                          {tx.pending ? <StatusBadge tone="warning">Pending</StatusBadge> : null}
                          <span style={{ fontWeight: 600 }}>
                            <MoneyText amount={tx.amountCad} currency="CAD" signed colorize />
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
