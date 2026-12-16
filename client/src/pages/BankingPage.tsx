import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CreditCard,
  Landmark,
  RefreshCw,
  X,
} from 'lucide-react';
import type { DashboardAccountSummary } from '@shared/types/api';
import type { ConnectionItem, RecurringItem, Transaction } from '@shared/types/finance';
import { api, ApiError } from '../api/client';
import {
  EmptyState,
  InstitutionLinkButton,
  KpiCard,
  MoneyText,
  PageBackButton,
  StatusBadge,
} from '../components/ui';
import { useApp } from '../context/AppContext';
import { formatDate, formatPct } from '../utils/format';
import { resolveInstitutionLinks } from '../utils/institutions';
import {
  buildAccountsHref,
  buildBudgetHref,
  buildOverviewHref,
  buildPlannerHref,
  buildTransactionHref,
  buildTransactionsHref,
} from '../utils/navigation';
import './BankingPage.css';

const DEMO_AS_OF_DATE = '2026-12-11';
const HIGH_APR_THRESHOLD = 10;

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function getLocalTodayIso(): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(
      new Date(),
    );
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted;
  } catch {
    // Fallback to local date parts below
  }
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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

function isCashAccount(acc: DashboardAccountSummary): boolean {
  return acc.accountClass === 'banking' && acc.subtype !== 'loc';
}

function isCreditOrLocAccount(acc: DashboardAccountSummary): boolean {
  return acc.accountClass === 'credit' || acc.subtype === 'loc';
}

function formatBillDueLabel(daysUntil: number): string {
  if (daysUntil < 0) return `Overdue ${Math.abs(daysUntil)}d`;
  if (daysUntil === 0) return 'Today';
  if (daysUntil === 1) return 'Tomorrow';
  return `In ${daysUntil}d`;
}

export function BankingPage() {
  const { workspace, refreshKey, fxRate, notify, systemStatus } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const [accounts, setAccounts] = useState<DashboardAccountSummary[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [connections, setConnections] = useState<ConnectionItem[]>([]);
  const [recurringItems, setRecurringItems] = useState<RecurringItem[]>([]);
  const [pendingReviewCount, setPendingReviewCount] = useState<number>(
    systemStatus?.pendingReviewCount ?? 0,
  );
  const [effectiveFx, setEffectiveFx] = useState<number>(fxRate);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const paramAccountId = searchParams.get('accountId')?.trim() ?? '';
  const paramHighlightId = searchParams.get('highlightId')?.trim() ?? '';
  const targetAccountId = paramAccountId || paramHighlightId;
  const rawSection = searchParams.get('section')?.trim() ?? '';
  const targetSection =
    rawSection === 'cash' || rawSection === 'credit' || rawSection === 'activity'
      ? rawSection
      : null;
  const institutionFilter = searchParams.get('institution')?.trim() ?? '';

  const flashTimersRef = useRef<Map<Element, number>>(new Map());
  const triggerFlash = useCallback(
    (el: HTMLElement | null, block: ScrollLogicalPosition = 'center') => {
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block });
      const prevTimer = flashTimersRef.current.get(el);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }
      el.classList.remove('highlight-flash');
      void el.offsetWidth;
      el.classList.add('highlight-flash');
      const timer = window.setTimeout(() => {
        el.classList.remove('highlight-flash');
        flashTimersRef.current.delete(el);
      }, 2100);
      flashTimersRef.current.set(el, timer);
    },
    [],
  );

  useEffect(() => {
    const timers = flashTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const scrollToSection = useCallback(
    (sectionId: 'banking-cash' | 'banking-credit' | 'banking-activity') => {
      const el = document.getElementById(sectionId);
      triggerFlash(el, 'start');
    },
    [triggerFlash],
  );

  const clearInstitutionFilter = useCallback(() => {
    const next = new URLSearchParams(searchParams);
    next.delete('institution');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const loadSeqRef = useRef(0);
  const loadData = useCallback(
    async (showSpinner = false) => {
      const seq = ++loadSeqRef.current;
      if (showSpinner) setLoading(true);
      setRefreshing(true);
      try {
        const [accRes, txRes, connRes, statusRes, budgetRes] = await Promise.all([
          api.accounts.list(workspace),
          api.transactions.list({ includeTransfers: false, limit: 60, offset: 0 }),
          api.connections.list().catch(() => null),
          api.system.status().catch(() => null),
          api.budget.overview().catch(() => null),
        ]);
        if (seq !== loadSeqRef.current) return;
        setAccounts(accRes.accounts);
        setTransactions(txRes.transactions);
        if (connRes) {
          setConnections(connRes.connections);
        }
        if (statusRes && typeof statusRes.pendingReviewCount === 'number') {
          setPendingReviewCount(statusRes.pendingReviewCount);
        } else if (typeof systemStatus?.pendingReviewCount === 'number') {
          setPendingReviewCount(systemStatus.pendingReviewCount);
        }
        if (budgetRes) {
          setRecurringItems(budgetRes.recurringItems ?? []);
        }
        if (typeof accRes.fxRate === 'number' && Number.isFinite(accRes.fxRate) && accRes.fxRate > 0) {
          setEffectiveFx(accRes.fxRate);
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        notify(err instanceof ApiError ? err.message : 'Unable to load banking data', 'error');
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [notify, systemStatus?.pendingReviewCount, workspace],
  );

  useEffect(() => {
    void loadData(accounts.length === 0);
  }, [loadData, refreshKey, workspace]); // eslint-disable-line react-hooks/exhaustive-deps

  const {
    cashAccounts,
    creditAccounts,
    recentBankingTxs,
    accountsById,
    allBankingCreditCount,
    badBankingConnections,
    stats,
  } = useMemo(() => {
    const visible = accounts.filter((a) => !a.isHidden);
    const allCash = visible.filter(isCashAccount);
    const allCredit = visible.filter(isCreditOrLocAccount);
    const allBankingIds = new Set([...allCash, ...allCredit].map((a) => a.id));

    const instNeedle = institutionFilter.toLowerCase();
    const matchesInst = (acc: DashboardAccountSummary) =>
      !instNeedle ||
      acc.institution.toLowerCase().includes(instNeedle) ||
      acc.name.toLowerCase().includes(instNeedle);

    const cash = allCash.filter(matchesInst);
    const credit = allCredit.filter(matchesInst);
    const scopedIds = new Set([...cash, ...credit].map((a) => a.id));

    const byId = new Map<string, DashboardAccountSummary>();
    for (const a of accounts) byId.set(a.id, a);

    const scopedActivity = transactions.filter((tx) => scopedIds.has(tx.accountId)).slice(0, 10);

    const badConns = connections.filter((c) => {
      if (c.status !== 'needs_reauth' && c.status !== 'error') return false;
      return (
        c.provider === 'plaid' ||
        (c.accountIds?.some((id) => allBankingIds.has(id)) ?? false) ||
        visible.some((a) => a.connectionId === c.id && (isCashAccount(a) || isCreditOrLocAccount(a)))
      );
    });

    const totalCashCad = round2(cash.reduce((s, a) => s + a.totalValueCad, 0));
    const totalCreditOwedCad = round2(credit.reduce((s, a) => s + Math.abs(a.totalValueCad), 0));
    const totalCreditLimitCad = round2(
      credit.reduce((s, a) => {
        const limit = Math.max(0, a.creditLimit ?? 0);
        const limitCad = a.currency !== 'CAD' ? limit * effectiveFx : limit;
        return s + limitCad;
      }, 0),
    );
    const availableCreditCad = round2(Math.max(0, totalCreditLimitCad - totalCreditOwedCad));
    const netLiquidCad = round2(totalCashCad - totalCreditOwedCad);

    return {
      cashAccounts: cash,
      creditAccounts: credit,
      recentBankingTxs: scopedActivity,
      accountsById: byId,
      allBankingCreditCount: allCash.length + allCredit.length,
      badBankingConnections: badConns,
      stats: {
        totalCashCad,
        totalCreditOwedCad,
        totalCreditLimitCad,
        availableCreditCad,
        netLiquidCad,
      },
    };
  }, [accounts, connections, effectiveFx, institutionFilter, transactions]);

  const upcomingBills = useMemo(() => {
    const asOfIso = workspace === 'demo' ? DEMO_AS_OF_DATE : getLocalTodayIso();
    const asOfMs = Date.parse(`${asOfIso}T00:00:00Z`);
    return recurringItems
      .filter((r) => r.active && !r.isIncome)
      .map((r) => {
        const dueMs = Date.parse(`${r.nextDueDate}T00:00:00Z`);
        const daysUntil = Number.isFinite(dueMs)
          ? Math.round((dueMs - asOfMs) / 86_400_000)
          : 999;
        return { ...r, daysUntil };
      })
      .filter((r) => r.daysUntil <= 14)
      .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate) || a.name.localeCompare(b.name));
  }, [recurringItems, workspace]);

  // Smooth-scroll & highlight target account row or section from URL params
  const lastHandledScrollRef = useRef<string>('');
  useEffect(() => {
    if (!targetAccountId && !targetSection) {
      lastHandledScrollRef.current = '';
      return;
    }
    if (loading) return;
    if (targetAccountId && accounts.length > 0) {
      const key = `${workspace}:acc:${targetAccountId}`;
      if (lastHandledScrollRef.current === key) return;
      const el = document.getElementById(`banking-account-${targetAccountId}`);
      if (el) {
        lastHandledScrollRef.current = key;
        triggerFlash(el, 'center');
      }
      return;
    }
    if (targetSection) {
      const key = `${workspace}:sec:${targetSection}`;
      if (lastHandledScrollRef.current === key) return;
      const el = document.getElementById(`banking-${targetSection}`);
      if (el) {
        lastHandledScrollRef.current = key;
        triggerFlash(el, 'start');
      }
    }
  }, [accounts.length, loading, targetAccountId, targetSection, triggerFlash, workspace]);

  const hasEnrichmentContent =
    badBankingConnections.length > 0 || pendingReviewCount > 0 || upcomingBills.length > 0;

  return (
    <div className="stack-lg">
      <div className="page-floating-actions-bar">
        <div className="page-glass-pill">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={refreshing}
            onClick={() => void loadData(false)}
          >
            <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
            <span>Refresh</span>
          </button>
          <InstitutionLinkButton
            size="sm"
            links={resolveInstitutionLinks([...cashAccounts, ...creditAccounts], 'bank')}
            fallbackLabel="Open Bank"
          />
          <Link to={buildAccountsHref({ tab: 'sync' })} className="btn btn-primary btn-sm">
            <span>Manage Sync</span>
            <ArrowRight size={14} />
          </Link>
        </div>
      </div>

      <div className="page-header page-header--glass">
        <div className="page-header-copy">
          <div className="page-title-row">
            <PageBackButton />
            <h1 className="page-title">Banking</h1>
          </div>
          <p className="page-subtitle">
            Chequing, savings, credit cards, lines of credit, and recent everyday activity.
          </p>
        </div>
      </div>

      {institutionFilter ? (
        <div className="banking-filter-bar" role="status">
          <span>
            Filtered by institution matching <strong>{institutionFilter}</strong> (
            {cashAccounts.length + creditAccounts.length} of {allBankingCreditCount} accounts)
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={clearInstitutionFilter}
          >
            <X size={13} />
            <span>Clear filter</span>
          </button>
        </div>
      ) : null}

      {hasEnrichmentContent ? (
        <div className="banking-enrichment-strip" aria-label="Banking health and upcoming bills">
          {badBankingConnections.length > 0 || pendingReviewCount > 0 ? (
            <div className="banking-enrichment-alerts">
              {badBankingConnections.map((conn) => {
                const isErr = conn.status === 'error';
                return (
                  <Link
                    key={conn.id}
                    to={buildAccountsHref({ tab: 'sync', connectionId: conn.id })}
                    className={`banking-enrichment-pill ${
                      isErr
                        ? 'banking-enrichment-pill--negative'
                        : 'banking-enrichment-pill--warning'
                    }`}
                  >
                    <AlertTriangle size={14} aria-hidden="true" />
                    <span>
                      {conn.institutionName}:{' '}
                      {conn.status === 'needs_reauth' ? 'Needs 2FA Re-auth' : 'Sync Error'}
                    </span>
                    <span style={{ textDecoration: 'underline' }}>Reconnect</span>
                  </Link>
                );
              })}

              {pendingReviewCount > 0 ? (
                <Link
                  to={buildTransactionsHref({ review: true })}
                  className="banking-enrichment-pill banking-enrichment-pill--info"
                >
                  <span className="dot-indicator dot-indicator--benchmark" aria-hidden="true" />
                  <span>
                    {pendingReviewCount} transaction{pendingReviewCount === 1 ? '' : 's'} pending
                    review
                  </span>
                  <ArrowRight size={13} aria-hidden="true" />
                </Link>
              ) : null}
            </div>
          ) : null}

          {upcomingBills.length > 0 ? (
            <div className="banking-bills-row">
              <span className="banking-bills-label">
                <CalendarClock size={14} aria-hidden="true" />
                <span>Upcoming bills (14d)</span>
              </span>
              <div className="banking-bills-chips">
                {upcomingBills.slice(0, 6).map((bill) => (
                  <Link
                    key={bill.id}
                    to={buildBudgetHref({ tab: 'bills', billId: bill.id })}
                    className="banking-bill-chip"
                    title={`Due ${formatDate(bill.nextDueDate, 'medium')} — view in Budget`}
                  >
                    <span>{bill.name}</span>
                    <MoneyText amount={Math.abs(bill.amount)} currency="CAD" />
                    <span
                      className={`banking-bill-chip-due${
                        bill.daysUntil < 0
                          ? ' is-overdue'
                          : bill.daysUntil <= 3
                            ? ' is-soon'
                            : ''
                      }`}
                    >
                      {formatBillDueLabel(bill.daysUntil)}
                    </span>
                  </Link>
                ))}
              </div>
              <Link to={buildBudgetHref({ tab: 'bills' })} className="inline-jump-link">
                {upcomingBills.length > 6
                  ? `All ${upcomingBills.length} Bills →`
                  : 'Manage Bills →'}
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* KPI Summary Strip */}
      <div className="banking-kpi-grid">
        <KpiCard
          label="Total Cash (CAD)"
          value={<MoneyText amount={stats.totalCashCad} currency="CAD" />}
          subtitle={`${cashAccounts.length} chequing & savings account${cashAccounts.length === 1 ? '' : 's'}`}
          onClick={() => scrollToSection('banking-cash')}
          title="Jump to Chequing & Savings"
        />
        <KpiCard
          label="Credit Card Balance (CAD)"
          value={<MoneyText amount={stats.totalCreditOwedCad} currency="CAD" />}
          subtitle={`${creditAccounts.length} credit & LOC account${creditAccounts.length === 1 ? '' : 's'}`}
          onClick={() => scrollToSection('banking-credit')}
          title="Jump to Credit Cards & Lines of Credit"
        />
        <KpiCard
          label="Available Credit (CAD)"
          value={<MoneyText amount={stats.availableCreditCad} currency="CAD" />}
          subtitle={
            stats.totalCreditLimitCad > 0
              ? `${formatPct((stats.totalCreditOwedCad / stats.totalCreditLimitCad) * 100, false, 1)} utilized`
              : 'No credit limit recorded — set in Accounts'
          }
          {...(stats.totalCreditLimitCad > 0
            ? {
                onClick: () => scrollToSection('banking-credit'),
                title: 'Jump to Credit Cards & Lines of Credit',
              }
            : {
                to: buildAccountsHref({ tab: 'accounts', class: 'credit' }),
                title: 'Set credit limits in Accounts & Sync',
              })}
        />
        <KpiCard
          label="Net Liquid Position (CAD)"
          value={<MoneyText amount={stats.netLiquidCad} currency="CAD" signed colorize />}
          subtitle="Cash minus credit balances · Overview"
          to={buildOverviewHref()}
          title="Open Net Worth Overview"
        />
      </div>

      {loading ? (
        <div className="card">
          <div className="card-body text-muted">Loading banking accounts…</div>
        </div>
      ) : (
        <>
          {/* Chequing & Savings */}
          <section id="banking-cash" className="card">
            <div className="card-header row-between">
              <div>
                <h2 className="card-title">Chequing &amp; Savings</h2>
                <p className="card-subtitle">Everyday cash and high-interest savings accounts</p>
              </div>
              <Link
                to={buildAccountsHref({ tab: 'accounts', class: 'banking' })}
                className="btn btn-ghost btn-sm"
              >
                Edit in Accounts &amp; Sync
              </Link>
            </div>
            <div className="card-body">
              {cashAccounts.length === 0 ? (
                institutionFilter ? (
                  <EmptyState
                    compact
                    title={`No banking accounts matching "${institutionFilter}"`}
                    description="Clear the active institution filter to see all chequing and savings accounts."
                    action={
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={clearInstitutionFilter}
                      >
                        Clear Filter
                      </button>
                    }
                  />
                ) : (
                  <EmptyState
                    compact
                    title="No banking accounts yet"
                    description="Connect your bank or add a chequing/savings account in Accounts & Sync."
                    action={
                      <Link
                        to={buildAccountsHref({ tab: 'sync' })}
                        className="btn btn-primary btn-sm"
                      >
                        Connect Bank
                      </Link>
                    }
                    secondaryAction={
                      <Link
                        to={buildAccountsHref({ tab: 'accounts', add: true, class: 'banking' })}
                        className="btn btn-secondary btn-sm"
                      >
                        Add Cash Account
                      </Link>
                    }
                  />
                )
              ) : (
                <div className="banking-list">
                  {cashAccounts.map((acc) => {
                    const txHref = buildTransactionsHref({ accountId: acc.id });
                    return (
                      <div
                        key={acc.id}
                        id={`banking-account-${acc.id}`}
                        className="banking-row banking-row--interactive is-clickable"
                        onClick={() => navigate(txHref)}
                      >
                        <Link
                          to={txHref}
                          className="banking-row-info-link"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Landmark size={18} className="text-muted" />
                          <div>
                            <div className="banking-row-title">
                              {acc.name}{' '}
                              {acc.mask ? (
                                <span className="banking-row-mask">••{acc.mask}</span>
                              ) : null}
                            </div>
                            <div className="banking-row-meta">
                              {acc.institution} · {subtypeLabel(acc.subtype)}
                              {acc.apr !== null ? ` · Yield ${formatPct(acc.apr, false, 2)}` : ''}
                            </div>
                          </div>
                        </Link>
                        <div className="banking-row-right">
                          <Link
                            to={txHref}
                            className="banking-row-amount-wrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="banking-row-amount">
                              <MoneyText amount={acc.balance} currency={acc.currency} />
                            </div>
                            {acc.currency !== 'CAD' ? (
                              <div className="banking-row-subamount">
                                <MoneyText amount={acc.totalValueCad} currency="CAD" />
                              </div>
                            ) : null}
                          </Link>
                          <div
                            className="banking-row-actions"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Link to={txHref} className="btn btn-secondary btn-sm">
                              Activity
                            </Link>
                            <Link
                              to={buildAccountsHref({ tab: 'accounts', editAccountId: acc.id })}
                              className="btn btn-ghost btn-sm"
                              data-no-blur-gate="true"
                              title={`Edit ${acc.name} in Accounts & Sync`}
                            >
                              Edit
                            </Link>
                            <Link
                              to={buildAccountsHref({ tab: 'import', accountId: acc.id })}
                              className="btn btn-ghost btn-sm banking-import-btn"
                              data-no-blur-gate="true"
                              title={`Import statement for ${acc.name}`}
                            >
                              Import
                            </Link>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Credit Cards & Lines of Credit */}
          <section id="banking-credit" className="card">
            <div className="card-header row-between">
              <div>
                <h2 className="card-title">Credit Cards &amp; Lines of Credit</h2>
                <p className="card-subtitle">Balances, credit limits, and utilization</p>
              </div>
              <div className="banking-header-actions">
                <Link
                  to={buildPlannerHref({ focus: 'debt' })}
                  className="btn btn-ghost btn-sm"
                >
                  Model Debt Paydown
                </Link>
                <Link
                  to={buildAccountsHref({ tab: 'accounts', class: 'credit' })}
                  className="btn btn-ghost btn-sm"
                >
                  Edit in Accounts
                </Link>
              </div>
            </div>
            <div className="card-body">
              {creditAccounts.length === 0 ? (
                institutionFilter ? (
                  <EmptyState
                    compact
                    title={`No credit or LOC accounts matching "${institutionFilter}"`}
                    description="Clear the active institution filter to see all credit cards and lines of credit."
                    action={
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={clearInstitutionFilter}
                      >
                        Clear Filter
                      </button>
                    }
                  />
                ) : (
                  <EmptyState
                    compact
                    title="No credit accounts yet"
                    description="Credit cards and lines of credit synced via Plaid or added manually will appear here."
                    action={
                      <Link
                        to={buildAccountsHref({ tab: 'sync' })}
                        className="btn btn-primary btn-sm"
                      >
                        Connect Bank
                      </Link>
                    }
                    secondaryAction={
                      <Link
                        to={buildAccountsHref({ tab: 'accounts', add: true, class: 'credit' })}
                        className="btn btn-secondary btn-sm"
                      >
                        Add Credit / LOC
                      </Link>
                    }
                  />
                )
              ) : (
                <div className="banking-list">
                  {creditAccounts.map((acc) => {
                    const owed = Math.abs(acc.balance);
                    const limit = acc.creditLimit ?? 0;
                    const utilPct = limit > 0 ? (owed / limit) * 100 : null;
                    const isHighApr = acc.apr !== null && acc.apr >= HIGH_APR_THRESHOLD;
                    const txHref = buildTransactionsHref({ accountId: acc.id });
                    const fillClass =
                      utilPct !== null && utilPct >= 70
                        ? 'banking-util-fill is-negative'
                        : utilPct !== null && utilPct >= 30
                          ? 'banking-util-fill is-warning'
                          : 'banking-util-fill';
                    return (
                      <div
                        key={acc.id}
                        id={`banking-account-${acc.id}`}
                        className="banking-row banking-row--stacked banking-row--interactive is-clickable"
                        onClick={() => navigate(txHref)}
                      >
                        <div className="banking-row-main">
                          <Link
                            to={txHref}
                            className="banking-row-info-link"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <CreditCard size={18} className="text-muted" />
                            <div>
                              <div className="banking-row-title">
                                {acc.name}{' '}
                                {acc.mask ? (
                                  <span className="banking-row-mask">••{acc.mask}</span>
                                ) : null}
                              </div>
                              <div className="banking-row-meta">
                                {acc.institution} · {subtypeLabel(acc.subtype)}
                                {acc.apr !== null ? ` · APR ${formatPct(acc.apr, false, 2)}` : ''}
                              </div>
                            </div>
                          </Link>
                          <div className="banking-row-right">
                            <Link
                              to={txHref}
                              className="banking-row-amount-wrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="banking-row-amount">
                                <MoneyText amount={owed} currency={acc.currency} />
                              </div>
                              {limit > 0 ? (
                                <div className="banking-row-subamount">
                                  Limit <MoneyText amount={limit} currency={acc.currency} />
                                </div>
                              ) : (
                                <div className="banking-row-subamount">No limit set</div>
                              )}
                            </Link>
                            <div
                              className="banking-row-actions"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <Link to={txHref} className="btn btn-secondary btn-sm">
                                Activity
                              </Link>
                              <Link
                                to={buildAccountsHref({ tab: 'accounts', editAccountId: acc.id })}
                                className="btn btn-ghost btn-sm"
                                data-no-blur-gate="true"
                                title={
                                  limit > 0
                                    ? `Edit ${acc.name} in Accounts & Sync`
                                    : `Set credit limit for ${acc.name}`
                                }
                              >
                                Edit
                              </Link>
                              <Link
                                to={buildAccountsHref({ tab: 'import', accountId: acc.id })}
                                className="btn btn-ghost btn-sm banking-import-btn"
                                data-no-blur-gate="true"
                                title={`Import statement for ${acc.name}`}
                              >
                                Import
                              </Link>
                              {isHighApr ? (
                                <Link
                                  to={buildPlannerHref({ focus: 'debt' })}
                                  className="btn btn-ghost btn-sm banking-paydown-btn"
                                  data-no-blur-gate="true"
                                  title="High APR — model debt paydown in Planning Lab"
                                >
                                  Paydown
                                </Link>
                              ) : null}
                            </div>
                          </div>
                        </div>

                        {utilPct !== null ? (
                          <div className="stack-xs">
                            <div className="banking-util-bar">
                              <div
                                className={fillClass}
                                style={{ width: `${Math.min(100, utilPct)}%` }}
                              />
                            </div>
                            <div className="banking-row-meta">{formatPct(utilPct, false, 1)} used</div>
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
          <section id="banking-activity" className="card">
            <div className="card-header row-between">
              <div>
                <h2 className="card-title">Recent Activity</h2>
                <p className="card-subtitle">
                  Latest non-transfer income and spending across banking &amp; credit accounts
                </p>
              </div>
              <Link
                to={buildTransactionsHref({ includeTransfers: false })}
                className="btn btn-ghost btn-sm"
              >
                View All Transactions
              </Link>
            </div>
            <div className="card-body">
              {recentBankingTxs.length === 0 ? (
                <EmptyState
                  compact
                  title="No recent transactions"
                  description="Transactions appear here after syncing your bank, importing a statement, or logging an entry."
                  action={
                    <Link
                      to={buildAccountsHref({ tab: 'sync' })}
                      className="btn btn-primary btn-sm"
                    >
                      Connect Bank
                    </Link>
                  }
                  secondaryAction={
                    <>
                      <Link
                        to={buildAccountsHref({ tab: 'import' })}
                        className="btn btn-secondary btn-sm"
                      >
                        Import Statement
                      </Link>
                      <Link
                        to={buildTransactionsHref({ add: true })}
                        className="btn btn-ghost btn-sm"
                      >
                        Add Transaction
                      </Link>
                    </>
                  }
                />
              ) : (
                <div className="banking-list">
                  {recentBankingTxs.map((tx) => {
                    const acc = accountsById.get(tx.accountId);
                    const txDetailHref = buildTransactionHref(tx);
                    const displayAccount = tx.accountName || acc?.name;
                    return (
                      <div
                        key={tx.id}
                        className="banking-row banking-row--link is-clickable"
                        onClick={() => navigate(txDetailHref)}
                      >
                        <Link
                          to={txDetailHref}
                          className="banking-activity-left"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="banking-activity-name">
                            {tx.displayMerchant || tx.merchant || tx.description}
                          </div>
                          <div className="banking-row-meta">
                            {formatDate(tx.date, 'short')}
                            {displayAccount ? ` · ${displayAccount}` : ''}
                            {tx.category ? ` · ${tx.category}` : ''}
                          </div>
                        </Link>
                        <div className="banking-row-right">
                          {tx.pending ? (
                            <StatusBadge
                              tone="warning"
                              to={buildTransactionsHref({ pending: true })}
                              onClick={(e) => e.stopPropagation()}
                              title="Filter pending transactions"
                            >
                              Pending
                            </StatusBadge>
                          ) : null}
                          <Link
                            to={txDetailHref}
                            className="banking-row-amount"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <MoneyText amount={tx.amountCad} currency="CAD" signed colorize />
                          </Link>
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
