import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight,
  Calculator,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  computeSalarySummary,
  type BudgetPacingStatus,
  type PacingBudgetCategoryStatus,
} from '@shared/analytics/budget';
import { calculatePayrollDeductions } from '@shared/analytics/payrollTax';
import type {
  BudgetCategoryStatus,
  BudgetOverviewResponse,
  CreateBudgetCategoryRequest,
  CreateRecurringItemRequest,
  CreateSavingsGoalRequest,
  DashboardAccountSummary,
  RecurringBill,
} from '@shared/types/api';
import type {
  PayFrequency,
  RecurringCadence,
  RecurringItem,
  SalaryDeduction,
  SalaryProfile,
  SavingsGoal,
  Transaction,
  TransactionBucket,
} from '@shared/types/finance';
import { ApiError, api } from '../api/client';
import {
  BUCKET_TOOLTIP_ITEMS,
  EmptyState,
  InfoTooltip,
  KpiCard,
  Modal,
  MoneyText,
  RecommendationsBox,
  MonthYearPopover,
  SegmentedControl,
  StatusBadge,
  type StatusTone,
  PageBackButton,
} from '../components/ui';
import { BudgetSixMonthChart } from '../components/budget/BudgetSixMonthChart';
import { MoveMoneyModal } from '../components/budget/MoveMoneyModal';
import { ReadyToAssignBar } from '../components/budget/ReadyToAssignBar';
import { SharedRulesPanel } from '../components/budget/SharedRulesPanel';
import { UpcomingBillsStrip } from '../components/budget/UpcomingBillsStrip';
import { useApp } from '../context/AppContext';
import {
  formatDate,
  formatPct,
  getBucketLabel,
  getCadenceLabel,
  getPayFrequencyLabel,
} from '../utils/format';
import { buildBudgetRecommendations } from '../utils/recommendations';
import {
  DEFAULT_BUDGET_SPLIT,
  formatSplitLabel,
  getBucketTargetPct,
  isValidBudgetSplit,
} from '../utils/budgetSplit';
import {
  buildAccountsHref,
  buildBankingHref,
  buildBudgetHref,
  buildInvestmentsHref,
  buildPlannerHref,
  buildTransactionHref,
  buildTransactionsHref,
} from '../utils/navigation';
import './BudgetPage.css';

const DEMO_DEFAULT_MONTH = '2026-12';
const DEMO_AS_OF_DATE = '2026-12-11';

const PROVINCES = [
  { code: 'AB', name: 'Alberta (AB)' },
  { code: 'BC', name: 'British Columbia (BC)' },
  { code: 'MB', name: 'Manitoba (MB)' },
  { code: 'NB', name: 'New Brunswick (NB)' },
  { code: 'NL', name: 'Newfoundland & Labrador (NL)' },
  { code: 'NS', name: 'Nova Scotia (NS)' },
  { code: 'NT', name: 'Northwest Territories (NT)' },
  { code: 'NU', name: 'Nunavut (NU)' },
  { code: 'ON', name: 'Ontario (ON)' },
  { code: 'PE', name: 'Prince Edward Island (PE)' },
  { code: 'QC', name: 'Quebec (QC)' },
  { code: 'SK', name: 'Saskatchewan (SK)' },
  { code: 'YT', name: 'Yukon (YT)' },
] as const;

const CATEGORY_SWATCHES = [
  '#22825F',
  '#2C5973',
  '#B47B2B',
  '#B84A39',
  '#4A7C6F',
  '#6E5A4F',
  '#2563eb',
  '#10b981',
  '#0ea5e9',
  '#f59e0b',
  '#9A5848',
];

const DEDUCTION_PRESETS: Array<{
  label: string;
  kind: SalaryDeduction['kind'];
  defaultAmount: number;
}> = [
  { label: 'Federal Income Tax', kind: 'tax', defaultAmount: 412.5 },
  { label: 'Provincial Income Tax', kind: 'tax', defaultAmount: 478.2 },
  { label: 'QPP / CPP', kind: 'statutory', defaultAmount: 196.4 },
  { label: 'EI (Employment Insurance)', kind: 'statutory', defaultAmount: 45.2 },
  { label: 'QPIP (RQAP)', kind: 'statutory', defaultAmount: 17.04 },
  { label: 'Group Health & Dental', kind: 'benefit', defaultAmount: 42.5 },
];

function getCurrentMonthYYYYMM(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseBudgetPeriodParam(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) return trimmed;
  if (/^\d{4}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-YTD$/i.test(trimmed)) return `${trimmed.slice(0, 4)}-YTD`;
  const rangeMatch = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
  if (rangeMatch && rangeMatch[1]! <= rangeMatch[2]!) return trimmed;
  return null;
}

function parseCustomRangePeriod(period: string): { from: string; to: string; days: number } | null {
  const match = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(period);
  if (!match) return null;
  const from = match[1]!;
  const to = match[2]!;
  if (from > to) return null;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const startMs = Date.UTC(fy!, fm! - 1, fd!);
  const endMs = Date.UTC(ty!, tm! - 1, td!);
  const days = Math.max(1, Math.floor((endMs - startMs) / 86400000) + 1);
  return { from, to, days };
}

function isYtdPeriod(period: string): boolean {
  return /^\d{4}-YTD$/i.test(period);
}

function isYearlyPeriod(period: string): boolean {
  return /^\d{4}$/.test(period);
}

function addDaysIso(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function formatBudgetPeriodLabel(period: string): string {
  const range = parseCustomRangePeriod(period);
  if (range) {
    return range.from === range.to
      ? formatDate(range.from, 'medium')
      : `${formatDate(range.from, 'medium')} – ${formatDate(range.to, 'medium')}`;
  }
  if (isYtdPeriod(period)) {
    return `${period.slice(0, 4)} YTD`;
  }
  if (isYearlyPeriod(period)) {
    return `${period} (Full Year)`;
  }
  return formatDate(period, 'long');
}

function getBudgetPeriodBounds(period: string, asOfDate: string): { from: string; to: string } {
  const range = parseCustomRangePeriod(period);
  if (range) {
    return { from: range.from, to: range.to };
  }
  if (isYtdPeriod(period)) {
    const year = period.slice(0, 4);
    const refYear = asOfDate.slice(0, 4);
    const to = refYear === year ? asOfDate : `${year}-12-31`;
    return { from: `${year}-01-01`, to };
  }
  if (isYearlyPeriod(period)) {
    return { from: `${period}-01-01`, to: `${period}-12-31` };
  }
  const [yStr, mStr] = period.split('-');
  const lastDay = new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate();
  return {
    from: `${period}-01`,
    to: `${period}-${String(lastDay).padStart(2, '0')}`,
  };
}

function getPeriodLimitMultiplier(period: string, refDate: string): number {
  const range = parseCustomRangePeriod(period);
  if (range) {
    return (range.days / 365.25) * 12;
  }
  if (isYearlyPeriod(period)) return 12;
  if (isYtdPeriod(period)) {
    const year = Number(period.slice(0, 4));
    const refYear = Number(refDate.slice(0, 4));
    if (!Number.isFinite(year)) return 12;
    if (year < refYear) return 12;
    if (year > refYear) return 0;
    const startMs = Date.UTC(year, 0, 1);
    const endMs = Date.UTC(year + 1, 0, 1);
    const daysInYear = Math.round((endMs - startMs) / 86400000);
    const refMonth = Number(refDate.slice(5, 7));
    const refDay = Number(refDate.slice(8, 10));
    const refMs = Date.UTC(year, refMonth - 1, refDay);
    const dayOfYear = Math.min(daysInYear, Math.max(1, Math.floor((refMs - startMs) / 86400000) + 1));
    return (dayOfYear / daysInYear) * 12;
  }
  return 1;
}

function shiftBudgetPeriod(period: string, delta: number): string {
  const range = parseCustomRangePeriod(period);
  if (range) {
    const step = delta * range.days;
    return `${addDaysIso(range.from, step)}..${addDaysIso(range.to, step)}`;
  }
  if (isYtdPeriod(period)) {
    const year = Number(period.slice(0, 4));
    return Number.isFinite(year) ? String(year + delta) : period;
  }
  if (isYearlyPeriod(period)) {
    const year = Number(period);
    return Number.isFinite(year) ? String(year + delta) : period;
  }
  const [yStr, mStr] = period.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return period;
  const total = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12;
  return `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}`;
}

function clampDateToMonth(isoDate: string, targetMonth: string): string {
  const range = parseCustomRangePeriod(targetMonth);
  if (range) {
    return range.to;
  }
  if (isYtdPeriod(targetMonth) || isYearlyPeriod(targetMonth)) {
    return `${targetMonth.slice(0, 4)}-01-01`;
  }
  const [yStr, mStr] = targetMonth.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return `${targetMonth}-01`;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const rawDay = Number(isoDate.slice(8, 10));
  const day = Number.isFinite(rawDay) ? Math.min(daysInMonth, Math.max(1, rawDay)) : 1;
  return `${targetMonth}-${String(day).padStart(2, '0')}`;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

interface MonthPacingInfo {
  dayOfMonth: number;
  daysInMonth: number;
  elapsedRatio: number;
  elapsedPct: number;
  state: 'past' | 'current' | 'future';
}

function computeMonthPacing(
  monthYYYYMM: string,
  workspace: 'demo' | 'live',
  selectedDate?: string,
): MonthPacingInfo {
  const refDate = workspace === 'demo' ? DEMO_AS_OF_DATE : getTodayIso();
  const range = parseCustomRangePeriod(monthYYYYMM);
  if (range) {
    return {
      dayOfMonth: range.days,
      daysInMonth: range.days,
      elapsedRatio: 1,
      elapsedPct: 100,
      state: range.to < refDate ? 'past' : range.from > refDate ? 'future' : 'current',
    };
  }

  if (isYtdPeriod(monthYYYYMM)) {
    const year = Number(monthYYYYMM.slice(0, 4));
    const startMs = Date.UTC(year, 0, 1);
    const endMs = Date.UTC(year + 1, 0, 1);
    const daysInYear = Math.round((endMs - startMs) / 86400000);
    const refYear = Number(refDate.slice(0, 4));
    if (year < refYear) {
      return { dayOfMonth: daysInYear, daysInMonth: daysInYear, elapsedRatio: 1, elapsedPct: 100, state: 'past' };
    }
    if (year > refYear) {
      return { dayOfMonth: 0, daysInMonth: daysInYear, elapsedRatio: 1, elapsedPct: 100, state: 'future' };
    }
    const refMonth = Number(refDate.slice(5, 7));
    const refDay = Number(refDate.slice(8, 10));
    const refMs = Date.UTC(year, refMonth - 1, refDay);
    const dayOfYear = Math.min(daysInYear, Math.max(1, Math.floor((refMs - startMs) / 86400000) + 1));
    return {
      dayOfMonth: dayOfYear,
      daysInMonth: daysInYear,
      elapsedRatio: 1,
      elapsedPct: 100,
      state: 'current',
    };
  }

  if (isYearlyPeriod(monthYYYYMM)) {
    const year = Number(monthYYYYMM);
    const startMs = Date.UTC(year, 0, 1);
    const endMs = Date.UTC(year + 1, 0, 1);
    const daysInYear = Math.round((endMs - startMs) / 86400000);
    const refYear = Number(refDate.slice(0, 4));
    if (year < refYear) {
      return { dayOfMonth: daysInYear, daysInMonth: daysInYear, elapsedRatio: 1, elapsedPct: 100, state: 'past' };
    }
    if (year > refYear) {
      return { dayOfMonth: 0, daysInMonth: daysInYear, elapsedRatio: 0, elapsedPct: 0, state: 'future' };
    }
    const refMonth = Number(refDate.slice(5, 7));
    const refDay = Number(refDate.slice(8, 10));
    const refMs = Date.UTC(year, refMonth - 1, refDay);
    const dayOfYear = Math.min(daysInYear, Math.max(1, Math.floor((refMs - startMs) / 86400000) + 1));
    const elapsedRatio = dayOfYear / daysInYear;
    return {
      dayOfMonth: dayOfYear,
      daysInMonth: daysInYear,
      elapsedRatio,
      elapsedPct: Math.round(elapsedRatio * 1000) / 10,
      state: 'current',
    };
  }

  const [yStr, mStr] = monthYYYYMM.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return { dayOfMonth: 30, daysInMonth: 30, elapsedRatio: 1, elapsedPct: 100, state: 'past' };
  }

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const refMonth = refDate.slice(0, 7);

  if (monthYYYYMM < refMonth) {
    return { dayOfMonth: daysInMonth, daysInMonth, elapsedRatio: 1, elapsedPct: 100, state: 'past' };
  }
  if (monthYYYYMM > refMonth) {
    return { dayOfMonth: 0, daysInMonth, elapsedRatio: 0, elapsedPct: 0, state: 'future' };
  }

  const activeDate =
    selectedDate && selectedDate.slice(0, 7) === monthYYYYMM ? selectedDate : refDate;
  const rawDay = Number(activeDate.slice(8, 10));
  const dayOfMonth = Number.isFinite(rawDay)
    ? Math.min(daysInMonth, Math.max(1, rawDay))
    : daysInMonth;
  const elapsedRatio = dayOfMonth / daysInMonth;
  return {
    dayOfMonth,
    daysInMonth,
    elapsedRatio,
    elapsedPct: Math.round(elapsedRatio * 1000) / 10,
    state: 'current',
  };
}

function computeFallbackPacingStatus(
  spentCad: number,
  monthlyLimit: number,
  elapsedRatio: number,
): BudgetPacingStatus {
  if (monthlyLimit > 0 ? spentCad > monthlyLimit : spentCad > 0) {
    return 'over';
  }
  let pacingRatio = 0;
  if (monthlyLimit > 0 && elapsedRatio > 0) {
    pacingRatio = spentCad / (monthlyLimit * elapsedRatio);
  } else if (monthlyLimit > 0 && elapsedRatio === 0) {
    pacingRatio = spentCad > 0 ? spentCad / monthlyLimit : 0;
  } else if (spentCad > 0) {
    pacingRatio = 1;
  }
  return pacingRatio > 1.05 ? 'watch' : 'on_track';
}

function getBucketTone(bucket: TransactionBucket): StatusTone {
  switch (bucket) {
    case 'needs':
      return 'benchmark';
    case 'wants':
      return 'warning';
    case 'savings':
    case 'income':
      return 'positive';
    case 'transfer':
      return 'neutral';
  }
}

interface CategoryStatusDisplay {
  tone: StatusTone;
  label: string;
  fillClass: 'is-positive' | 'is-warning' | 'is-near-limit' | 'is-negative' | 'is-muted';
  showTick: boolean;
  isNoLimit: boolean;
}

function getCategoryStatusDisplay(
  spentCad: number,
  periodLimit: number,
  utilizationPct: number,
  pacingStatus: BudgetPacingStatus,
): CategoryStatusDisplay {
  if (periodLimit <= 0) {
    if (spentCad <= 0) {
      return {
        tone: 'neutral',
        label: 'No Limit',
        fillClass: 'is-muted',
        showTick: false,
        isNoLimit: true,
      };
    }
    return {
      tone: 'negative',
      label: 'Unbudgeted',
      fillClass: 'is-negative',
      showTick: false,
      isNoLimit: false,
    };
  }
  if (pacingStatus === 'over' || spentCad > periodLimit) {
    return {
      tone: 'negative',
      label: 'Over Budget',
      fillClass: 'is-negative',
      showTick: true,
      isNoLimit: false,
    };
  }
  if (utilizationPct >= 85) {
    return {
      tone: 'warning',
      label: 'Near Limit',
      fillClass: 'is-near-limit',
      showTick: true,
      isNoLimit: false,
    };
  }
  if (pacingStatus === 'watch') {
    return {
      tone: 'warning',
      label: 'Fast Pace',
      fillClass: 'is-warning',
      showTick: true,
      isNoLimit: false,
    };
  }
  return {
    tone: 'positive',
    label: 'On Track',
    fillClass: 'is-positive',
    showTick: true,
    isNoLimit: false,
  };
}

function getDeductionKindLabel(kind: SalaryDeduction['kind']): string {
  switch (kind) {
    case 'tax':
      return 'Income Tax';
    case 'statutory':
      return 'Statutory';
    case 'benefit':
      return 'Benefits';
    case 'retirement_match':
      return 'Employer Match';
    case 'other':
      return 'Other';
  }
}

function formatMonthsToGoal(months: number): string {
  if (months <= 0) return 'Reached';
  if (months < 12) return `${months} mo`;
  const years = Math.floor(months / 12);
  const rem = months % 12;
  return rem === 0 ? `${years} yr` : `${years} yr ${rem} mo`;
}

type BudgetTab = 'overview' | 'categories' | 'bills' | 'salary';
type CategoryFilter = 'all' | 'needs' | 'wants' | 'savings';
type CategoryStatusFilter = 'all' | 'over' | 'watch' | 'rollover';

const BUDGET_TABS: Array<{ id: BudgetTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'categories', label: 'Categories' },
  { id: 'bills', label: 'Bills & Goals' },
  { id: 'salary', label: 'Salary' },
];

const SINGLE_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function isSingleMonthPeriod(period: string): boolean {
  return SINGLE_MONTH_RE.test(period);
}

function shiftMonthYYYYMM(ym: string, deltaMonths: number): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1 + deltaMonths, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

interface SalaryDraft {
  name: string;
  province: string;
  payFrequency: PayFrequency;
  grossPerPay: string;
  employerMatchPerPay: string;
  autoCalcNet: boolean;
  manualNetPerPay: string;
  deductions: Array<{
    id: string;
    label: string;
    kind: SalaryDeduction['kind'];
    amount: string;
  }>;
}

interface CategoryModalState {
  open: boolean;
  editingId: string | null;
  parentId: string | null;
  name: string;
  bucket: TransactionBucket;
  monthlyLimit: string;
  rolloverEnabled: boolean;
  color: string;
}

interface RecurringModalState {
  open: boolean;
  editingId: string | null;
  name: string;
  merchant: string;
  amount: string;
  isIncome: boolean;
  cadence: RecurringCadence;
  category: string;
  bucket: TransactionBucket;
  nextDueDate: string;
  accountId: string;
  active: boolean;
}

interface GoalModalState {
  open: boolean;
  editingId: string | null;
  name: string;
  targetAmount: string;
  currentAmount: string;
  monthlyContribution: string;
  targetDate: string;
  linkedAccountId: string;
  autoSyncBalance: boolean;
  priority: string;
}

type DeleteTarget =
  | { kind: 'category'; id: string; name: string }
  | { kind: 'recurring'; id: string; name: string }
  | { kind: 'goal'; id: string; name: string }
  | null;

export function BudgetPage() {
  const {
    workspace,
    province: appProvince,
    budgetSplit,
    updateBudgetSplit,
    refreshKey,
    bumpRefresh,
    notify,
  } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const defaultMonth = workspace === 'demo' ? DEMO_DEFAULT_MONTH : getCurrentMonthYYYYMM();
  const defaultAsOfDate = workspace === 'demo' ? DEMO_AS_OF_DATE : getTodayIso();

  const patchSearchParams = useCallback(
    (mutate: (params: URLSearchParams) => void) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          mutate(next);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const rawTabParam = searchParams.get('tab');
  const urlMonthParam = searchParams.get('month');
  const urlBucketParam = searchParams.get('bucket');
  const urlStatusParam = searchParams.get('status');
  const urlSearchParam = searchParams.get('search') ?? '';
  const urlCategoryIdParam = searchParams.get('categoryId');
  const urlCategoryNameParam = searchParams.get('category');
  const urlEditLimitParam = searchParams.get('editLimit') === '1';
  const urlExcludeAuditParam = searchParams.get('excludeAudit') ?? '';
  const urlBillIdParam = searchParams.get('billId');
  const urlGoalIdParam = searchParams.get('goalId');
  const urlSectionParam = searchParams.get('section');
  const urlEditSplitParam = searchParams.get('editSplit') === '1';
  const urlEditSalaryParam = searchParams.get('editSalary') === '1';

  const activeTab: BudgetTab = useMemo(() => {
    if (
      rawTabParam === 'overview' ||
      rawTabParam === 'categories' ||
      rawTabParam === 'bills' ||
      rawTabParam === 'salary'
    ) {
      return rawTabParam;
    }
    if (
      urlBillIdParam ||
      urlGoalIdParam ||
      urlSectionParam === 'goals' ||
      urlSectionParam === 'recurring'
    ) {
      return 'bills';
    }
    if (
      urlCategoryIdParam ||
      urlCategoryNameParam ||
      urlBucketParam ||
      urlStatusParam ||
      urlSearchParam ||
      urlExcludeAuditParam
    ) {
      return 'categories';
    }
    return 'overview';
  }, [
    rawTabParam,
    urlBillIdParam,
    urlGoalIdParam,
    urlSectionParam,
    urlCategoryIdParam,
    urlCategoryNameParam,
    urlBucketParam,
    urlStatusParam,
    urlSearchParam,
    urlExcludeAuditParam,
  ]);

  const month = useMemo(
    () => parseBudgetPeriodParam(urlMonthParam) ?? defaultMonth,
    [urlMonthParam, defaultMonth],
  );

  const [selectedDate, setSelectedDate] = useState<string>(() =>
    clampDateToMonth(defaultAsOfDate, month),
  );
  const prevWorkspaceRef = useRef(workspace);

  useEffect(() => {
    setSelectedDate((prev) => clampDateToMonth(prev, month));
  }, [month]);

  useEffect(() => {
    if (prevWorkspaceRef.current !== workspace) {
      prevWorkspaceRef.current = workspace;
      const nextDefaultAsOf = workspace === 'demo' ? DEMO_AS_OF_DATE : getTodayIso();
      setSelectedDate(nextDefaultAsOf);
      patchSearchParams((next) => {
        next.delete('month');
        next.delete('categoryId');
        next.delete('category');
        next.delete('editLimit');
        next.delete('billId');
        next.delete('goalId');
      });
    }
  }, [workspace, patchSearchParams]);

  const setActiveTab = useCallback(
    (tab: BudgetTab) => {
      patchSearchParams((next) => {
        if (tab === 'overview') {
          next.delete('tab');
        } else {
          next.set('tab', tab);
        }
        next.delete('section');
      });
    },
    [patchSearchParams],
  );

  const handleSelectMonth = useCallback(
    (nextPeriod: string) => {
      const normalized = parseBudgetPeriodParam(nextPeriod) ?? defaultMonth;
      setSelectedDate((prev) => clampDateToMonth(prev, normalized));
      patchSearchParams((next) => {
        if (normalized === defaultMonth) {
          next.delete('month');
        } else {
          next.set('month', normalized);
        }
      });
    },
    [defaultMonth, patchSearchParams],
  );

  const categoryFilter: CategoryFilter =
    urlBucketParam === 'needs' || urlBucketParam === 'wants' || urlBucketParam === 'savings'
      ? urlBucketParam
      : 'all';
  const categoryStatusFilter: CategoryStatusFilter =
    urlStatusParam === 'over' || urlStatusParam === 'watch' || urlStatusParam === 'rollover'
      ? urlStatusParam
      : 'all';
  const categorySearch = urlSearchParam;

  const setCategoryFilter = useCallback(
    (bucket: CategoryFilter) => {
      patchSearchParams((next) => {
        if (bucket === 'all') {
          next.delete('bucket');
        } else {
          next.set('bucket', bucket);
        }
      });
    },
    [patchSearchParams],
  );

  const setCategoryStatusFilter = useCallback(
    (status: CategoryStatusFilter) => {
      patchSearchParams((next) => {
        if (status === 'all') {
          next.delete('status');
        } else {
          next.set('status', status);
        }
      });
    },
    [patchSearchParams],
  );

  const setCategorySearch = useCallback(
    (q: string) => {
      patchSearchParams((next) => {
        if (q.trim() === '' && q === '') {
          next.delete('search');
        } else {
          next.set('search', q);
        }
      });
    },
    [patchSearchParams],
  );

  const excludedAuditSet = useMemo(() => {
    const set = new Set<'remove' | 'review'>();
    for (const part of urlExcludeAuditParam.split(',')) {
      const clean = part.trim().toLowerCase();
      if (clean === 'remove' || clean === 'review') {
        set.add(clean);
      }
    }
    return set;
  }, [urlExcludeAuditParam]);

  const excludeRemove = excludedAuditSet.has('remove');
  const excludeReview = excludedAuditSet.has('review');

  const excludeAuditParam = useMemo(() => {
    const parts: string[] = [];
    if (excludeRemove) parts.push('remove');
    if (excludeReview) parts.push('review');
    return parts.join(',');
  }, [excludeRemove, excludeReview]);

  const toggleExcludeAudit = useCallback(
    (tag: 'remove' | 'review') => {
      patchSearchParams((next) => {
        const current = new Set(
          (next.get('excludeAudit') ?? '')
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter((s): s is 'remove' | 'review' => s === 'remove' || s === 'review'),
        );
        if (current.has(tag)) {
          current.delete(tag);
        } else {
          current.add(tag);
        }
        const ordered = (['remove', 'review'] as const).filter((t) => current.has(t));
        if (ordered.length === 0) {
          next.delete('excludeAudit');
        } else {
          next.set('excludeAudit', ordered.join(','));
        }
      });
    },
    [patchSearchParams],
  );

  const resetExcludeAudit = useCallback(() => {
    patchSearchParams((next) => {
      next.delete('excludeAudit');
    });
  }, [patchSearchParams]);

  const [overview, setOverview] = useState<BudgetOverviewResponse | null>(null);
  const [accounts, setAccounts] = useState<DashboardAccountSummary[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [copyingLimits, setCopyingLimits] = useState<boolean>(false);
  const [inlineLimitId, setInlineLimitId] = useState<string | null>(null);
  const [inlineLimitValue, setInlineLimitValue] = useState<string>('');
  const [savingInlineId, setSavingInlineId] = useState<string | null>(null);
  const [editingSplit, setEditingSplit] = useState(false);
  const [savingSplit, setSavingSplit] = useState(false);
  const [splitDraft, setSplitDraft] = useState<{ needs: string; wants: string; savings: string }>({
    needs: String(budgetSplit.needs),
    wants: String(budgetSplit.wants),
    savings: String(budgetSplit.savings),
  });

  // Recurring auto-detect state
  const [autoDetecting, setAutoDetecting] = useState<boolean>(false);

  // Salary Editor Modal
  const [salaryModalOpen, setSalaryModalOpen] = useState<boolean>(false);
  const [salaryDraft, setSalaryDraft] = useState<SalaryDraft | null>(null);
  const [savingSalary, setSavingSalary] = useState<boolean>(false);

  // Category Modal
  const [categoryModal, setCategoryModal] = useState<CategoryModalState>({
    open: false,
    editingId: null,
    parentId: null,
    name: '',
    bucket: 'needs',
    monthlyLimit: '250',
    rolloverEnabled: false,
    color: CATEGORY_SWATCHES[0],
  });
  const [savingCategory, setSavingCategory] = useState<boolean>(false);
  const [togglingRolloverId, setTogglingRolloverId] = useState<string | null>(null);
  const [markingPaidId, setMarkingPaidId] = useState<string | null>(null);
  const [moveMoneyModal, setMoveMoneyModal] = useState<{
    open: boolean;
    fromId: string | 'ready_to_assign';
    toId: string;
    amount?: number;
  }>({
    open: false,
    fromId: 'ready_to_assign',
    toId: '',
    amount: undefined,
  });

  // Recurring Modal
  const [recurringModal, setRecurringModal] = useState<RecurringModalState>({
    open: false,
    editingId: null,
    name: '',
    merchant: '',
    amount: '',
    isIncome: false,
    cadence: 'monthly',
    category: 'Subscriptions',
    bucket: 'wants',
    nextDueDate: workspace === 'demo' ? '2026-12-18' : getTodayIso(),
    accountId: '',
    active: true,
  });
  const [savingRecurring, setSavingRecurring] = useState<boolean>(false);

  // Goal Modal & Sync state
  const [goalModal, setGoalModal] = useState<GoalModalState>({
    open: false,
    editingId: null,
    name: '',
    targetAmount: '',
    currentAmount: '0',
    monthlyContribution: '250',
    targetDate: '',
    linkedAccountId: '',
    autoSyncBalance: false,
    priority: '1',
  });
  const [savingGoal, setSavingGoal] = useState<boolean>(false);
  const [syncingGoalId, setSyncingGoalId] = useState<string | null>(null);
  const [togglingGoalAutoSyncId, setTogglingGoalAutoSyncId] = useState<string | null>(null);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null);
  const [deleting, setDeleting] = useState<boolean>(false);

  // Expandable category expenses dropdown
  const [expandedCategoryId, setExpandedCategoryId] = useState<string | null>(null);
  const [categoryTxMap, setCategoryTxMap] = useState<
    Record<
      string,
      { loading: boolean; error: string | null; items: Transaction[]; totalCount: number }
    >
  >({});

  // Audit preview toggles ("What if I hadn't spent Remove / Review?")
  const [auditTxMap, setAuditTxMap] = useState<
    Record<string, { loading: boolean; error: string | null; items: Transaction[] }>
  >({});
  const [hoveredAuditKey, setHoveredAuditKey] = useState<string | null>(null);
  const [baselineSpent, setBaselineSpent] = useState<{
    key: string;
    map: Record<string, number>;
  }>({ key: '', map: {} });
  const [auditToggleFlash, setAuditToggleFlash] = useState<boolean>(false);

  const budgetSeqRef = useRef(0);
  const loadBudgetData = useCallback(
    async (targetMonth: string, showSpinner = false) => {
      const seq = ++budgetSeqRef.current;
      if (showSpinner) setLoading(true);
      setError(null);
      try {
        const [budgetRes, accountsRes] = await Promise.all([
          api.budget.overview(targetMonth, excludeAuditParam || undefined),
          api.accounts.list(),
        ]);
        if (seq !== budgetSeqRef.current) return;
        if (!excludeAuditParam) {
          const nextMap: Record<string, number> = {};
          for (const cat of budgetRes.categories) {
            nextMap[cat.id] = cat.spentCad;
          }
          setBaselineSpent({ key: `${targetMonth}|${workspace}`, map: nextMap });
        }
        setOverview(budgetRes);
        setAccounts(accountsRes.accounts);
      } catch (err) {
        if (seq !== budgetSeqRef.current) return;
        const msg = err instanceof ApiError ? err.message : 'Unable to load budget overview';
        setError(msg);
      } finally {
        if (seq === budgetSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [excludeAuditParam, workspace],
  );

  useEffect(() => {
    if (!excludeAuditParam) {
      setAuditToggleFlash(false);
      return;
    }
    setAuditToggleFlash(true);
    const timer = window.setTimeout(() => setAuditToggleFlash(false), 1200);
    return () => window.clearTimeout(timer);
  }, [excludeAuditParam]);

  useEffect(() => {
    void loadBudgetData(month, overview === null);
  }, [loadBudgetData, month, refreshKey, workspace]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset cached category & audit drilldowns when workspace or data refreshes
  useEffect(() => {
    setCategoryTxMap({});
    setAuditTxMap({});
  }, [refreshKey, workspace]);

  // Parent-category -> child subcategory names lookup for rollup queries & Transactions links
  const childCategoryNamesById = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!overview) return map;
    for (const cat of overview.categories) {
      if (cat.parentId) {
        const list = map.get(cat.parentId) ?? [];
        list.push(cat.name);
        map.set(cat.parentId, list);
      }
    }
    return map;
  }, [overview]);

  const buildCategoryTransactionsHref = useCallback(
    (catOrName: string | { id: string; name: string }, period: string): string => {
      const { from, to } = getBudgetPeriodBounds(period, defaultAsOfDate);
      if (typeof catOrName === 'string') {
        const matched = overview?.categories.find(
          (c) => c.name.toLowerCase() === catOrName.toLowerCase(),
        );
        const childNames = matched ? (childCategoryNamesById.get(matched.id) ?? []) : [];
        return buildTransactionsHref({
          ...(childNames.length > 0
            ? { categories: [matched!.name, ...childNames] }
            : { category: matched?.name ?? catOrName }),
          from,
          to,
          includeTransfers: false,
        });
      }
      const childNames = childCategoryNamesById.get(catOrName.id) ?? [];
      return buildTransactionsHref({
        ...(childNames.length > 0
          ? { categories: [catOrName.name, ...childNames] }
          : { category: catOrName.name }),
        from,
        to,
        includeTransfers: false,
      });
    },
    [childCategoryNamesById, defaultAsOfDate, overview],
  );

  const flashScrollRafRef = useRef<number>(0);
  const flashScrollTimerRef = useRef<number>(0);

  useEffect(
    () => () => {
      if (flashScrollRafRef.current) {
        window.cancelAnimationFrame(flashScrollRafRef.current);
      }
      if (flashScrollTimerRef.current) {
        window.clearTimeout(flashScrollTimerRef.current);
      }
    },
    [],
  );

  const flashAndScrollElement = useCallback(
    (elementId: string, block: ScrollLogicalPosition = 'center') => {
      if (typeof document === 'undefined') return;
      if (flashScrollRafRef.current) {
        window.cancelAnimationFrame(flashScrollRafRef.current);
        flashScrollRafRef.current = 0;
      }
      if (flashScrollTimerRef.current) {
        window.clearTimeout(flashScrollTimerRef.current);
        flashScrollTimerRef.current = 0;
      }

      let attempts = 0;
      const tryLocate = () => {
        const el = document.getElementById(elementId);
        if (el) {
          flashScrollRafRef.current = 0;
          el.scrollIntoView({ behavior: 'smooth', block });
          el.classList.remove('highlight-flash');
          void el.offsetWidth;
          el.classList.add('highlight-flash');
          flashScrollTimerRef.current = window.setTimeout(() => {
            el.classList.remove('highlight-flash');
            flashScrollTimerRef.current = 0;
          }, 2100);
          return;
        }
        attempts += 1;
        if (attempts < 8) {
          flashScrollRafRef.current = window.requestAnimationFrame(tryLocate);
        } else {
          flashScrollRafRef.current = 0;
        }
      };
      flashScrollRafRef.current = window.requestAnimationFrame(tryLocate);
    },
    [],
  );

  const fetchAuditTransactions = useCallback(
    async (tag: 'remove' | 'review', targetPeriod: string) => {
      const cacheKey = `${targetPeriod}:${tag}`;
      if (auditTxMap[cacheKey]) return;
      const { from, to } = getBudgetPeriodBounds(targetPeriod, defaultAsOfDate);

      setAuditTxMap((prev) => ({
        ...prev,
        [cacheKey]: { loading: true, error: null, items: [] },
      }));

      try {
        const res = await api.transactions.list({
          auditTag: tag,
          from,
          to,
          includeTransfers: false,
          limit: 100,
        });
        const expenses = res.transactions.filter(
          (tx) => !tx.isTransfer && tx.bucket !== 'transfer' && tx.amountCad < 0,
        );
        setAuditTxMap((prev) => ({
          ...prev,
          [cacheKey]: { loading: false, error: null, items: expenses },
        }));
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : 'Unable to load flagged transactions';
        setAuditTxMap((prev) => ({
          ...prev,
          [cacheKey]: { loading: false, error: msg, items: [] },
        }));
      }
    },
    [auditTxMap, defaultAsOfDate],
  );

  const renderAuditHoverPopover = (
    tag: 'remove' | 'review',
    totalCad: number,
    count: number,
    align: 'left' | 'right' = 'left',
  ) => {
    const entry = auditTxMap[`${month}:${tag}`];
    const label = tag === 'remove' ? 'Remove transactions' : 'Review transactions';
    return (
      <div
        className={`audit-hover-popover is-${tag} is-align-${align}`}
        role="tooltip"
        aria-label={label}
      >
        <div className="audit-hover-header">
          <span className="audit-hover-title">
            <span className={`audit-hover-dot is-${tag}`} aria-hidden="true" />
            <span>
              {label} ({count})
            </span>
          </span>
          <span className="audit-hover-total tabular-nums">
            <MoneyText amount={totalCad} />
          </span>
        </div>

        <div className="audit-hover-body">
          {!entry || entry.loading ? (
            <div className="audit-hover-empty">Loading transactions…</div>
          ) : entry.error ? (
            <div className="audit-hover-empty text-negative">{entry.error}</div>
          ) : entry.items.length === 0 ? (
            <div className="audit-hover-empty">No {tag} transactions in this period.</div>
          ) : (
            entry.items.map((tx) => (
              <Link
                key={tx.id}
                to={buildTransactionHref(tx)}
                className="audit-hover-row audit-hover-row--interactive"
              >
                <div className="audit-hover-row-main">
                  <span className="audit-hover-name">
                    {tx.displayMerchant || tx.merchant || tx.description || 'Untitled'}
                  </span>
                  <span className="audit-hover-category">{tx.category || 'Uncategorized'}</span>
                </div>
                <span className="audit-hover-amount tabular-nums">
                  <MoneyText amount={Math.abs(tx.amountCad)} />
                </span>
              </Link>
            ))
          )}
        </div>
      </div>
    );
  };

  const fetchCategoryExpenses = useCallback(
    async (cat: { id: string; name: string }, targetPeriod: string) => {
      const cacheKey = `${targetPeriod}:${cat.id}`;
      const { from, to } = getBudgetPeriodBounds(targetPeriod, defaultAsOfDate);
      const childNames = childCategoryNamesById.get(cat.id) ?? [];
      const treeNames = [cat.name, ...childNames];

      setCategoryTxMap((prev) => ({
        ...prev,
        [cacheKey]: { loading: true, error: null, items: [], totalCount: 0 },
      }));

      try {
        const res = await api.transactions.list({
          ...(treeNames.length > 1 ? { categories: treeNames } : { category: cat.name }),
          from,
          to,
          includeTransfers: false,
          limit: 50,
        });
        setCategoryTxMap((prev) => ({
          ...prev,
          [cacheKey]: {
            loading: false,
            error: null,
            items: res.transactions,
            totalCount: res.totalCount,
          },
        }));
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : 'Unable to load category expenses';
        setCategoryTxMap((prev) => ({
          ...prev,
          [cacheKey]: { loading: false, error: msg, items: [], totalCount: 0 },
        }));
      }
    },
    [childCategoryNamesById, defaultAsOfDate],
  );

  const lastManualExpandIdRef = useRef<string | null>(null);

  const toggleCategoryExpand = useCallback(
    (cat: { id: string; name: string }) => {
      const isCollapsing = expandedCategoryId === cat.id;
      const nextId = isCollapsing ? null : cat.id;
      lastManualExpandIdRef.current = nextId;
      setExpandedCategoryId(nextId);
      if (nextId) {
        const cacheKey = `${month}:${cat.id}`;
        if (!categoryTxMap[cacheKey]) {
          void fetchCategoryExpenses(cat, month);
        }
      }
      patchSearchParams((next) => {
        next.delete('category');
        next.delete('editLimit');
        if (nextId) {
          next.set('categoryId', nextId);
        } else {
          next.delete('categoryId');
        }
      });
    },
    [categoryTxMap, expandedCategoryId, fetchCategoryExpenses, month, patchSearchParams],
  );

  // Re-fetch currently expanded category when the selected month changes
  useEffect(() => {
    if (!expandedCategoryId || !overview) return;
    const cat = overview.categories.find((c) => c.id === expandedCategoryId);
    if (!cat) return;
    const cacheKey = `${month}:${cat.id}`;
    if (!categoryTxMap[cacheKey]) {
      void fetchCategoryExpenses(cat, month);
    }
  }, [month, expandedCategoryId, overview, categoryTxMap, fetchCategoryExpenses]);

  const accountsById = useMemo(() => {
    const map: Record<string, DashboardAccountSummary> = {};
    for (const acc of accounts) {
      map[acc.id] = acc;
    }
    return map;
  }, [accounts]);

  const monthPacing = useMemo(
    () => computeMonthPacing(month, workspace, selectedDate),
    [month, workspace, selectedDate],
  );

  const salaryProfile = overview?.salaryProfile ?? null;
  const salarySummary = useMemo(() => computeSalarySummary(salaryProfile), [salaryProfile]);

  const employeeDeductions = useMemo(() => {
    if (!salaryProfile) return [];
    return salaryProfile.deductions.filter(
      (d) => !d.isEmployerMatch && d.kind !== 'retirement_match',
    );
  }, [salaryProfile]);

  const salaryBreakdownSegments = useMemo(() => {
    if (!salaryProfile || salaryProfile.grossPerPay <= 0) {
      return { netPct: 0, taxPct: 0, statutoryPct: 0, benefitPct: 0 };
    }
    const gross = salaryProfile.grossPerPay;
    const taxSum = employeeDeductions
      .filter((d) => d.kind === 'tax')
      .reduce((s, d) => s + d.amount, 0);
    const statutorySum = employeeDeductions
      .filter((d) => d.kind === 'statutory')
      .reduce((s, d) => s + d.amount, 0);
    const benefitSum = employeeDeductions
      .filter((d) => d.kind === 'benefit' || d.kind === 'other')
      .reduce((s, d) => s + d.amount, 0);

    const netPct = Math.max(0, Math.min(100, (salaryProfile.netPerPay / gross) * 100));
    const taxPct = Math.max(0, Math.min(100 - netPct, (taxSum / gross) * 100));
    const statutoryPct = Math.max(0, Math.min(100 - netPct - taxPct, (statutorySum / gross) * 100));
    const benefitPct = Math.max(
      0,
      Math.min(100 - netPct - taxPct - statutoryPct, (benefitSum / gross) * 100),
    );
    return { netPct, taxPct, statutoryPct, benefitPct };
  }, [employeeDeductions, salaryProfile]);

  // Top KPI calculations
  const actualIncome = overview?.actualIncomeThisMonthCad ?? 0;
  const totalSpent = overview?.totalSpentThisMonthCad ?? 0;
  const totalBudgeted = overview?.totalBudgetedCad ?? 0;
  const netSavings = round2(actualIncome - totalSpent);
  const savingsRatePct = actualIncome > 0 ? (netSavings / actualIncome) * 100 : 0;
  const budgetUtilizationPct =
    totalBudgeted > 0 ? (totalSpent / totalBudgeted) * 100 : totalSpent > 0 ? 100 : 0;

  // Filtered categories (main categories followed by their subcategories)
  const mainCategories = useMemo(() => {
    if (!overview) return [];
    return overview.categories.filter((c) => !c.parentId);
  }, [overview]);

  const visibleCategories = useMemo(() => {
    if (!overview) return [];
    const base =
      categoryFilter === 'all'
        ? overview.categories.filter(
            (c) => c.bucket === 'needs' || c.bucket === 'wants' || c.bucket === 'savings',
          )
        : overview.categories.filter((c) => c.bucket === categoryFilter);

    const byId = new Set(base.map((c) => c.id));
    const childrenByParent = new Map<string, typeof base>();
    const roots: typeof base = [];
    for (const cat of base) {
      if (cat.parentId && byId.has(cat.parentId)) {
        const list = childrenByParent.get(cat.parentId) ?? [];
        list.push(cat);
        childrenByParent.set(cat.parentId, list);
      } else {
        roots.push(cat);
      }
    }

    const q = categorySearch.trim().toLowerCase();
    const matchesSearch = (cat: (typeof base)[number]) =>
      !q || cat.name.toLowerCase().includes(q);
    const matchesStatus = (cat: (typeof base)[number]) => {
      if (categoryStatusFilter === 'all') return true;
      if (categoryStatusFilter === 'rollover') {
        return Boolean(cat.rolloverEnabled);
      }
      const pacingStatus =
        'pacingStatus' in cat
          ? (cat as Partial<PacingBudgetCategoryStatus>).pacingStatus
          : undefined;
      if (categoryStatusFilter === 'over') {
        return (
          (cat.availableCad ?? cat.remainingCad) < 0 ||
          cat.utilizationPct > 100 ||
          pacingStatus === 'over'
        );
      }
      // 'watch'
      return (
        pacingStatus === 'watch' ||
        (cat.utilizationPct >= 80 && cat.utilizationPct <= 100)
      );
    };
    const matchesBoth = (cat: (typeof base)[number]) =>
      matchesSearch(cat) && matchesStatus(cat);

    const isFiltered = Boolean(q) || categoryStatusFilter !== 'all';
    const ordered: typeof base = [];
    for (const root of roots) {
      const children = childrenByParent.get(root.id) ?? [];
      if (!isFiltered) {
        ordered.push(root, ...children);
        continue;
      }
      const rootMatches = matchesBoth(root);
      const matchingChildren = children.filter(matchesBoth);
      if (rootMatches) {
        // When root matches search/status, keep its matching children (or all children if only search matched root name).
        const keepChildren =
          categoryStatusFilter === 'all' && q && root.name.toLowerCase().includes(q)
            ? children
            : matchingChildren;
        ordered.push(root, ...keepChildren);
      } else if (matchingChildren.length > 0) {
        ordered.push(root, ...matchingChildren);
      }
    }
    return ordered;
  }, [categoryFilter, categorySearch, categoryStatusFilter, overview]);

  const filteredCategoryTotals = useMemo(() => {
    const multiplier = getPeriodLimitMultiplier(month, defaultAsOfDate);
    const topLevel = visibleCategories.filter((c) => !c.parentId);
    const budgeted = round2(
      topLevel.reduce(
        (sum, c) => sum + round2(Math.max(0, c.monthlyLimit) * multiplier),
        0,
      ),
    );
    const spent = round2(topLevel.reduce((sum, c) => sum + c.spentCad, 0));
    return { budgeted, spent, remaining: round2(budgeted - spent) };
  }, [defaultAsOfDate, month, visibleCategories]);

  // Recurring totals
  const recurringIncomeMonthlyCad = useMemo(() => {
    if (!overview) return 0;
    const sum = overview.recurringItems
      .filter((r) => r.active && r.isIncome)
      .reduce((acc, r) => {
        switch (r.cadence) {
          case 'weekly':
            return acc + r.amount * (52 / 12);
          case 'biweekly':
            return acc + r.amount * (26 / 12);
          case 'monthly':
            return acc + r.amount;
          case 'quarterly':
            return acc + r.amount / 3;
          case 'annual':
            return acc + r.amount / 12;
        }
      }, 0);
    return round2(sum);
  }, [overview]);

  const upcomingBills = useMemo(() => {
    if (!overview) return { items: [], total7d: 0, total30d: 0, overdueCount: 0 };
    const todayIso = workspace === 'demo' ? DEMO_AS_OF_DATE : getTodayIso();
    const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
    const items = overview.recurringItems
      .filter((r) => r.active && !r.isIncome)
      .map((r) => {
        const dueMs = Date.parse(`${r.nextDueDate}T00:00:00Z`);
        const daysUntil = Number.isFinite(dueMs)
          ? Math.round((dueMs - todayMs) / (24 * 60 * 60 * 1000))
          : 0;
        return { ...r, daysUntil };
      })
      .filter((r) => r.daysUntil <= 30)
      .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate) || a.name.localeCompare(b.name));

    let total7d = 0;
    let total30d = 0;
    let overdueCount = 0;
    for (const item of items) {
      const amt = Math.abs(item.amount);
      total30d += amt;
      if (item.daysUntil <= 7) total7d += amt;
      if (item.daysUntil < 0) overdueCount += 1;
    }
    return {
      items,
      total7d: round2(total7d),
      total30d: round2(total30d),
      overdueCount,
    };
  }, [overview, workspace]);

  const overspentCategories = useMemo<BudgetCategoryStatus[]>(() => {
    if (!overview) return [];
    return overview.categories.filter(
      (c) =>
        (c.bucket === 'needs' || c.bucket === 'wants' || c.bucket === 'savings') &&
        (c.availableCad ?? c.remainingCad) < -0.005,
    );
  }, [overview]);

  const upcoming14DaysSummary = useMemo(() => {
    if (overview?.upcoming14Days) {
      return overview.upcoming14Days;
    }
    const items = upcomingBills.items.filter((b) => b.daysUntil <= 14).map((b) => ({
      ...b,
      daysUntilDue: b.daysUntil,
      isOverdue: b.daysUntil < 0,
      isDueWithin14Days: true,
    }));
    const totalCad = round2(items.reduce((s, b) => s + Math.abs(b.amount), 0));
    return { items, totalCad, count: items.length };
  }, [overview, upcomingBills.items]);

  // Split bar normalized widths
  const splitVisualPcts = useMemo(() => {
    const breakdown = overview?.bucketBreakdown ?? [];
    const needs = breakdown.find((b) => b.bucket === 'needs')?.actualPct ?? 0;
    const wants = breakdown.find((b) => b.bucket === 'wants')?.actualPct ?? 0;
    const savings = breakdown.find((b) => b.bucket === 'savings')?.actualPct ?? 0;
    const total = needs + wants + savings;
    if (total <= 0) {
      return { needsW: 0, wantsW: 0, savingsW: 0, hasData: false };
    }
    return {
      needsW: (needs / total) * 100,
      wantsW: (wants / total) * 100,
      savingsW: (savings / total) * 100,
      hasData: true,
    };
  }, [overview]);

  // ---- Salary Editor handlers ----
  const openSalaryModal = useCallback(() => {
    if (salaryProfile) {
      const empDeds = salaryProfile.deductions
        .filter((d) => !d.isEmployerMatch && d.kind !== 'retirement_match')
        .map((d) => ({
          id: d.id,
          label: d.label,
          kind: d.kind,
          amount: String(d.amount),
        }));
      const empSum = empDeds.reduce((s, d) => s + (Number(d.amount) || 0), 0);
      const calcNet = Math.max(0, round2(salaryProfile.grossPerPay - empSum));
      const matchesAuto = Math.abs(calcNet - salaryProfile.netPerPay) < 0.05;
      setSalaryDraft({
        name: salaryProfile.name,
        province: salaryProfile.province || appProvince,
        payFrequency: salaryProfile.payFrequency,
        grossPerPay: String(salaryProfile.grossPerPay),
        employerMatchPerPay: String(salaryProfile.employerMatchPerPay),
        autoCalcNet: matchesAuto,
        manualNetPerPay: String(salaryProfile.netPerPay),
        deductions: empDeds,
      });
    } else {
      const calc = calculatePayrollDeductions({
        province: appProvince,
        payFrequency: 'biweekly',
        grossPerPay: 3000,
      });
      setSalaryDraft({
        name: 'Primary Paycheque',
        province: appProvince,
        payFrequency: 'biweekly',
        grossPerPay: '3000',
        employerMatchPerPay: '120',
        autoCalcNet: true,
        manualNetPerPay: calc.netPerPay.toFixed(2),
        deductions: calc.deductions.map((d) => ({
          id: d.id,
          label: d.label,
          kind: d.kind,
          amount: d.amount.toFixed(2),
        })),
      });
    }
    setSalaryModalOpen(true);
  }, [appProvince, salaryProfile]);

  const salaryDraftPreview = useMemo(() => {
    if (!salaryDraft) return null;
    const gross = Math.max(0, Number(salaryDraft.grossPerPay) || 0);
    const match = Math.max(0, Number(salaryDraft.employerMatchPerPay) || 0);
    const parsedDeds: SalaryDeduction[] = salaryDraft.deductions
      .filter((d) => d.label.trim().length > 0)
      .map((d) => ({
        id: d.id,
        label: d.label.trim(),
        kind: d.kind,
        amount: Math.max(0, Number(d.amount) || 0),
      }));
    const empDedSum = parsedDeds.reduce((s, d) => s + d.amount, 0);
    const net = salaryDraft.autoCalcNet
      ? Math.max(0, round2(gross - empDedSum))
      : Math.max(0, Number(salaryDraft.manualNetPerPay) || 0);

    const fullDeductions: SalaryDeduction[] =
      match > 0
        ? [
            ...parsedDeds,
            {
              id: 'ded-rrsp-match',
              label: 'Employer RRSP Match',
              amount: match,
              kind: 'retirement_match',
              isEmployerMatch: true,
            },
          ]
        : parsedDeds;

    const profile: SalaryProfile = {
      id: salaryProfile?.id ?? 'draft',
      workspace,
      name: salaryDraft.name.trim() || 'Primary Paycheque',
      payFrequency: salaryDraft.payFrequency,
      grossPerPay: gross,
      netPerPay: net,
      deductions: fullDeductions,
      employerMatchPerPay: match,
      province: salaryDraft.province,
      updatedAt: '',
    };

    return {
      profile,
      summary: computeSalarySummary(profile),
      employeeDeductionsPerPay: round2(empDedSum),
    };
  }, [salaryDraft, salaryProfile?.id, workspace]);

  const handleAddDeductionRow = (preset?: {
    label: string;
    kind: SalaryDeduction['kind'];
    defaultAmount: number;
  }) => {
    if (!salaryDraft) return;
    const id = `ded-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setSalaryDraft({
      ...salaryDraft,
      deductions: [
        ...salaryDraft.deductions,
        {
          id,
          label: preset?.label ?? '',
          kind: preset?.kind ?? 'other',
          amount: preset ? String(preset.defaultAmount) : '0',
        },
      ],
    });
  };

  const handleLoadQuebecSampleSalary = () => {
    setSalaryDraft({
      name: 'Quebec Bi-Weekly Salary',
      province: 'QC',
      payFrequency: 'biweekly',
      grossPerPay: '3450',
      employerMatchPerPay: '138',
      autoCalcNet: true,
      manualNetPerPay: '2258.16',
      deductions: [
        { id: 'ded-fed-tax', label: 'Federal Income Tax', kind: 'tax', amount: '412.50' },
        { id: 'ded-qc-tax', label: 'Quebec Provincial Tax', kind: 'tax', amount: '478.20' },
        { id: 'ded-qpp', label: 'QPP (RRQ)', kind: 'statutory', amount: '196.40' },
        { id: 'ded-ei', label: 'EI (Assurance-emploi)', kind: 'statutory', amount: '45.20' },
        { id: 'ded-qpip', label: 'QPIP (RQAP)', kind: 'statutory', amount: '17.04' },
        { id: 'ded-health', label: 'Group Health & Dental', kind: 'benefit', amount: '42.50' },
      ],
    });
  };

  const handleAutoCalculateDeductions = () => {
    if (!salaryDraft) return;
    const gross = Math.max(0, Number(salaryDraft.grossPerPay) || 0);
    if (gross <= 0) {
      notify('Enter your Gross Per Paycheque first to auto-calculate taxes.', 'error');
      return;
    }

    const result = calculatePayrollDeductions({
      province: salaryDraft.province,
      payFrequency: salaryDraft.payFrequency,
      grossPerPay: gross,
    });

    const preservedRows = salaryDraft.deductions.filter(
      (d) => d.kind === 'benefit' || d.kind === 'other',
    );

    const calculatedRows = result.deductions.map((d) => ({
      id: d.id,
      label: d.label,
      kind: d.kind,
      amount: d.amount.toFixed(2),
    }));

    setSalaryDraft({
      ...salaryDraft,
      autoCalcNet: true,
      deductions: [...calculatedRows, ...preservedRows],
    });
    notify(
      `Calculated 2026 ${result.province} taxes & statutory deductions (est. net $${result.netPerPay.toFixed(2)} before benefits).`,
      'success',
    );
  };

  const handleSaveSalary = async (e: FormEvent) => {
    e.preventDefault();
    if (!salaryDraft || !salaryDraftPreview) return;
    if (!salaryDraft.name.trim()) {
      notify('Please enter a salary profile name.', 'error');
      return;
    }

    setSavingSalary(true);
    try {
      await api.budget.upsertSalary({
        name: salaryDraftPreview.profile.name,
        payFrequency: salaryDraftPreview.profile.payFrequency,
        grossPerPay: salaryDraftPreview.profile.grossPerPay,
        netPerPay: salaryDraftPreview.profile.netPerPay,
        deductions: salaryDraftPreview.profile.deductions,
        employerMatchPerPay: salaryDraftPreview.profile.employerMatchPerPay,
        province: salaryDraftPreview.profile.province,
      });
      setSalaryModalOpen(false);
      notify('Salary & paycheque profile saved.', 'success');
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to save salary profile', 'error');
    } finally {
      setSavingSalary(false);
    }
  };

  // ---- Inline Category Limit handlers ----
  const startInlineLimitEdit = (cat: BudgetOverviewResponse['categories'][number]) => {
    setInlineLimitId(cat.id);
    setInlineLimitValue(String(cat.monthlyLimit));
  };

  const cancelInlineLimitEdit = () => {
    setInlineLimitId(null);
    setInlineLimitValue('');
  };

  const commitInlineLimitEdit = async (catId: string) => {
    if (inlineLimitValue.trim() === '') {
      notify('Monthly limit must be a non-negative dollar amount.', 'error');
      return;
    }
    const parsed = Number(inlineLimitValue);
    if (!Number.isFinite(parsed) || parsed < 0) {
      notify('Monthly limit must be a non-negative dollar amount.', 'error');
      return;
    }
    setSavingInlineId(catId);
    try {
      const value = round2(parsed);
      if (isSingleMonthPeriod(month)) {
        await api.budget.setCategoryMonthLimit(catId, { month, monthlyLimit: value });
        notify(`Saved limit for ${formatDate(month, 'short')}.`, 'success');
      } else {
        await api.budget.updateCategory(catId, { monthlyLimit: value });
        notify('Category limit updated.', 'success');
      }
      setInlineLimitId(null);
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to update category limit', 'error');
    } finally {
      setSavingInlineId(null);
    }
  };

  const handleCopyLastMonthLimits = async () => {
    if (!isSingleMonthPeriod(month)) return;
    const fromMonth = shiftMonthYYYYMM(month, -1);
    setCopyingLimits(true);
    try {
      const res = await api.budget.copyMonthLimits({ fromMonth, toMonth: month });
      notify(
        `Copied ${res.copiedCount} ${res.copiedCount === 1 ? 'limit' : 'limits'} from ${formatDate(fromMonth, 'short')}.`,
        'success',
      );
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to copy last month limits', 'error');
    } finally {
      setCopyingLimits(false);
    }
  };

  // ---- Category Modal handlers ----
  const openCreateCategoryModal = () => {
    setCategoryModal({
      open: true,
      editingId: null,
      parentId: null,
      name: '',
      bucket: categoryFilter === 'all' ? 'needs' : categoryFilter,
      monthlyLimit: '200',
      rolloverEnabled: false,
      color: CATEGORY_SWATCHES[0],
    });
  };

  const openCreateSubcategoryModal = (parent: BudgetOverviewResponse['categories'][number]) => {
    setCategoryModal({
      open: true,
      editingId: null,
      parentId: parent.id,
      name: '',
      bucket: parent.bucket,
      monthlyLimit: '100',
      rolloverEnabled: Boolean(parent.rolloverEnabled),
      color: parent.color || CATEGORY_SWATCHES[0],
    });
  };

  const openEditCategoryModal = (cat: BudgetOverviewResponse['categories'][number]) => {
    setCategoryModal({
      open: true,
      editingId: cat.id,
      parentId: cat.parentId ?? null,
      name: cat.name,
      bucket: cat.bucket,
      monthlyLimit: String(cat.monthlyLimit),
      rolloverEnabled: Boolean(cat.rolloverEnabled),
      color: cat.color || CATEGORY_SWATCHES[0],
    });
  };

  const handleSaveCategory = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = categoryModal.name.trim();
    const limitNum = Number(categoryModal.monthlyLimit);
    if (!trimmed) {
      notify('Category name is required.', 'error');
      return;
    }
    if (!Number.isFinite(limitNum) || limitNum < 0) {
      notify('Monthly limit must be 0 or greater.', 'error');
      return;
    }

    setSavingCategory(true);
    try {
      const payload: CreateBudgetCategoryRequest = {
        name: trimmed,
        bucket: categoryModal.bucket,
        parentId: categoryModal.parentId || null,
        monthlyLimit: round2(limitNum),
        rolloverEnabled: categoryModal.rolloverEnabled,
        color: categoryModal.color,
      };
      if (categoryModal.editingId) {
        await api.budget.updateCategory(categoryModal.editingId, payload);
        notify(`Updated category "${trimmed}".`, 'success');
      } else {
        await api.budget.createCategory(payload);
        notify(`Added category "${trimmed}".`, 'success');
      }
      setCategoryModal((prev) => ({ ...prev, open: false }));
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to save category', 'error');
    } finally {
      setSavingCategory(false);
    }
  };

  const handleToggleCategoryRollover = async (cat: BudgetCategoryStatus) => {
    setTogglingRolloverId(cat.id);
    try {
      const nextVal = !cat.rolloverEnabled;
      await api.budget.updateCategory(cat.id, { rolloverEnabled: nextVal });
      notify(
        `${cat.name} rollover ${nextVal ? 'enabled' : 'disabled'}.`,
        'info',
      );
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to toggle rollover', 'error');
    } finally {
      setTogglingRolloverId(null);
    }
  };

  const openMoveMoneyModal = useCallback(() => {
    setMoveMoneyModal({
      open: true,
      fromId: 'ready_to_assign',
      toId: overspentCategories[0]?.id ?? '',
      amount: undefined,
    });
  }, [overspentCategories]);

  const openCoverOverspendingModal = useCallback(
    (cat: BudgetCategoryStatus) => {
      const deficit = Math.max(0, round2(Math.abs(cat.availableCad ?? cat.remainingCad)));
      setMoveMoneyModal({
        open: true,
        fromId:
          (overview?.readyToAssignCad ?? 0) > 0
            ? 'ready_to_assign'
            : (overview?.categories.find(
                (c) => c.id !== cat.id && (c.availableCad ?? c.remainingCad) > 0,
              )?.id ?? 'ready_to_assign'),
        toId: cat.id,
        amount: deficit > 0 ? deficit : undefined,
      });
    },
    [overview],
  );

  const handleMarkRecurringPaid = async (bill: RecurringBill) => {
    setMarkingPaidId(bill.id);
    try {
      const res = await api.budget.markRecurringPaid(bill.id);
      notify(
        `Marked "${bill.name}" paid — next due ${formatDate(res.nextDueDate, 'medium')}.`,
        'success',
      );
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to mark bill paid', 'error');
    } finally {
      setMarkingPaidId(null);
    }
  };

  // ---- Recurring handlers ----
  const handleAutoDetectRecurring = async () => {
    setAutoDetecting(true);
    try {
      const res = await api.budget.autoDetectRecurring();
      if (res.addedCount > 0) {
        notify(
          `Detected ${res.detected.length} recurring pattern${res.detected.length === 1 ? '' : 's'} (${res.addedCount} new added).`,
          'success',
        );
      } else {
        notify(
          `Scanned ledger: ${res.detected.length} recurring pattern${res.detected.length === 1 ? '' : 's'} already tracked.`,
          'info',
        );
      }
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Auto-detect failed', 'error');
    } finally {
      setAutoDetecting(false);
    }
  };

  const handleToggleRecurringActive = async (item: RecurringItem) => {
    try {
      await api.budget.updateRecurring(item.id, { active: !item.active });
      notify(
        `${item.name} ${!item.active ? 'activated' : 'paused'}.`,
        'info',
      );
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to update recurring item', 'error');
    }
  };

  const openCreateRecurringModal = () => {
    const defaultCategory = overview?.categories[0]?.name ?? 'Subscriptions';
    setRecurringModal({
      open: true,
      editingId: null,
      name: '',
      merchant: '',
      amount: '',
      isIncome: false,
      cadence: 'monthly',
      category: defaultCategory,
      bucket: 'needs',
      nextDueDate: workspace === 'demo' ? '2026-12-20' : getTodayIso(),
      accountId: accounts[0]?.id ?? '',
      active: true,
    });
  };

  const openEditRecurringModal = (item: RecurringItem) => {
    setRecurringModal({
      open: true,
      editingId: item.id,
      name: item.name,
      merchant: item.merchant,
      amount: String(item.amount),
      isIncome: item.isIncome,
      cadence: item.cadence,
      category: item.category,
      bucket: item.bucket,
      nextDueDate: item.nextDueDate,
      accountId: item.accountId ?? '',
      active: item.active,
    });
  };

  const handleSaveRecurring = async (e: FormEvent) => {
    e.preventDefault();
    const amountNum = Number(recurringModal.amount);
    if (!recurringModal.name.trim()) {
      notify('Name is required.', 'error');
      return;
    }
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      notify('Amount must be greater than zero.', 'error');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(recurringModal.nextDueDate)) {
      notify('Next due date must be YYYY-MM-DD.', 'error');
      return;
    }

    setSavingRecurring(true);
    try {
      const payload: CreateRecurringItemRequest = {
        name: recurringModal.name.trim(),
        merchant: recurringModal.merchant.trim() || recurringModal.name.trim(),
        amount: round2(amountNum),
        isIncome: recurringModal.isIncome,
        cadence: recurringModal.cadence,
        category: recurringModal.category.trim() || (recurringModal.isIncome ? 'Payroll' : 'Utilities'),
        bucket: recurringModal.isIncome ? 'income' : recurringModal.bucket,
        nextDueDate: recurringModal.nextDueDate,
        accountId: recurringModal.accountId || null,
        active: recurringModal.active,
      };
      if (recurringModal.editingId) {
        await api.budget.updateRecurring(recurringModal.editingId, payload);
        notify(`Updated "${payload.name}".`, 'success');
      } else {
        await api.budget.createRecurring(payload);
        notify(`Added recurring item "${payload.name}".`, 'success');
      }
      setRecurringModal((prev) => ({ ...prev, open: false }));
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to save recurring item', 'error');
    } finally {
      setSavingRecurring(false);
    }
  };

  // ---- Savings Goals handlers ----
  const openCreateGoalModal = () => {
    setGoalModal({
      open: true,
      editingId: null,
      name: '',
      targetAmount: '10000',
      currentAmount: '0',
      monthlyContribution: '300',
      targetDate: '',
      linkedAccountId: '',
      autoSyncBalance: false,
      priority: String((overview?.savingsGoals.length ?? 0) + 1),
    });
  };

  const openEditGoalModal = (goal: SavingsGoal) => {
    setGoalModal({
      open: true,
      editingId: goal.id,
      name: goal.name,
      targetAmount: String(goal.targetAmount),
      currentAmount: String(goal.currentAmount),
      monthlyContribution: String(goal.monthlyContribution),
      targetDate: goal.targetDate ?? '',
      linkedAccountId: goal.linkedAccountId ?? '',
      autoSyncBalance: Boolean(goal.autoSyncBalance && goal.linkedAccountId),
      priority: String(goal.priority),
    });
  };

  const handleSaveGoal = async (e: FormEvent) => {
    e.preventDefault();
    const targetNum = Number(goalModal.targetAmount);
    const currentNum = Number(goalModal.currentAmount);
    const monthlyNum = Number(goalModal.monthlyContribution);
    const priorityNum = Math.max(1, Math.round(Number(goalModal.priority) || 1));

    if (!goalModal.name.trim()) {
      notify('Goal name is required.', 'error');
      return;
    }
    if (!Number.isFinite(targetNum) || targetNum <= 0) {
      notify('Target amount must be greater than zero.', 'error');
      return;
    }
    if (!Number.isFinite(currentNum) || currentNum < 0 || !Number.isFinite(monthlyNum) || monthlyNum < 0) {
      notify('Current and monthly amounts must be non-negative.', 'error');
      return;
    }

    setSavingGoal(true);
    try {
      const payload: CreateSavingsGoalRequest = {
        name: goalModal.name.trim(),
        targetAmount: round2(targetNum),
        currentAmount: round2(currentNum),
        monthlyContribution: round2(monthlyNum),
        targetDate: goalModal.targetDate.trim() ? goalModal.targetDate.trim() : null,
        linkedAccountId: goalModal.linkedAccountId || null,
        autoSyncBalance: Boolean(goalModal.linkedAccountId && goalModal.autoSyncBalance),
        priority: priorityNum,
      };
      if (goalModal.editingId) {
        await api.budget.updateGoal(goalModal.editingId, payload);
        notify(`Updated goal "${payload.name}".`, 'success');
      } else {
        await api.budget.createGoal(payload);
        notify(`Created goal "${payload.name}".`, 'success');
      }
      setGoalModal((prev) => ({ ...prev, open: false }));
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to save goal', 'error');
    } finally {
      setSavingGoal(false);
    }
  };

  const handleToggleGoalAutoSync = async (goal: SavingsGoal) => {
    if (!goal.linkedAccountId) return;
    setTogglingGoalAutoSyncId(goal.id);
    try {
      const nextAuto = !goal.autoSyncBalance;
      await api.budget.updateGoal(goal.id, { autoSyncBalance: nextAuto });
      notify(
        nextAuto
          ? `Enabled auto-sync for "${goal.name}".`
          : `Switched "${goal.name}" to manual balance.`,
        'info',
      );
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to update goal sync', 'error');
    } finally {
      setTogglingGoalAutoSyncId(null);
    }
  };

  const handleSyncGoalBalance = async (goal: SavingsGoal) => {
    if (!goal.linkedAccountId) return;
    setSyncingGoalId(goal.id);
    try {
      const res = await api.budget.syncGoalBalance(goal.id);
      notify(
        `Synced "${res.goal.name}" to linked account balance ($${res.goal.currentAmount.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}).`,
        'success',
      );
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to sync goal balance', 'error');
    } finally {
      setSyncingGoalId(null);
    }
  };

  // ---- Delete confirmation ----
  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      if (deleteTarget.kind === 'category') {
        await api.budget.deleteCategory(deleteTarget.id);
        notify(`Deleted category "${deleteTarget.name}".`, 'success');
      } else if (deleteTarget.kind === 'recurring') {
        await api.budget.deleteRecurring(deleteTarget.id);
        notify(`Deleted recurring item "${deleteTarget.name}".`, 'success');
      } else {
        await api.budget.deleteGoal(deleteTarget.id);
        notify(`Deleted goal "${deleteTarget.name}".`, 'success');
      }
      setDeleteTarget(null);
      await loadBudgetData(month);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Delete failed', 'error');
    } finally {
      setDeleting(false);
    }
  };

  // ---- Deep-link URL reactions (categoryId, category, editLimit, billId, goalId, section, editSplit, editSalary) ----
  const handledCatDeepLinkRef = useRef<string>('');
  useEffect(() => {
    if (!overview) return;
    if (!urlCategoryIdParam && !urlCategoryNameParam) {
      handledCatDeepLinkRef.current = '';
      return;
    }
    const targetCat = urlCategoryIdParam
      ? overview.categories.find((c) => c.id === urlCategoryIdParam)
      : overview.categories.find(
          (c) => c.name.toLowerCase() === (urlCategoryNameParam ?? '').toLowerCase(),
        );
    if (!targetCat) return;

    const deepKey = `${location.key}|${activeTab}|${month}|${targetCat.id}|${urlEditLimitParam ? '1' : '0'}`;
    if (handledCatDeepLinkRef.current === deepKey) return;
    handledCatDeepLinkRef.current = deepKey;

    if (lastManualExpandIdRef.current === targetCat.id && !urlEditLimitParam) {
      lastManualExpandIdRef.current = null;
      return;
    }

    setExpandedCategoryId(targetCat.id);
    const cacheKey = `${month}:${targetCat.id}`;
    if (!categoryTxMap[cacheKey]) {
      void fetchCategoryExpenses(targetCat, month);
    }

    if (urlEditLimitParam) {
      setInlineLimitId(targetCat.id);
      setInlineLimitValue(String(targetCat.monthlyLimit));
      patchSearchParams((next) => {
        next.delete('editLimit');
      });
    }

    if (activeTab === 'categories') {
      flashAndScrollElement(`budget-cat-${targetCat.id}`, 'center');
    }
  }, [
    overview,
    activeTab,
    month,
    location.key,
    urlCategoryIdParam,
    urlCategoryNameParam,
    urlEditLimitParam,
    categoryTxMap,
    fetchCategoryExpenses,
    patchSearchParams,
    flashAndScrollElement,
  ]);

  const handledBillGoalDeepLinkRef = useRef<string>('');
  useEffect(() => {
    if (!overview || activeTab !== 'bills') return;
    if (!urlBillIdParam && !urlGoalIdParam) {
      handledBillGoalDeepLinkRef.current = '';
      return;
    }
    const deepKey = `${location.key}|${urlBillIdParam ?? ''}|${urlGoalIdParam ?? ''}`;
    if (handledBillGoalDeepLinkRef.current === deepKey) return;

    if (urlBillIdParam && overview.recurringItems.some((r) => r.id === urlBillIdParam)) {
      handledBillGoalDeepLinkRef.current = deepKey;
      flashAndScrollElement(`budget-bill-${urlBillIdParam}`, 'center');
      return;
    }
    if (urlGoalIdParam && overview.savingsGoals.some((g) => g.id === urlGoalIdParam)) {
      handledBillGoalDeepLinkRef.current = deepKey;
      flashAndScrollElement(`budget-goal-${urlGoalIdParam}`, 'center');
    }
  }, [overview, activeTab, location.key, urlBillIdParam, urlGoalIdParam, flashAndScrollElement]);

  const handledSectionDeepLinkRef = useRef<string>('');
  useEffect(() => {
    if (!overview || !urlSectionParam) {
      if (!urlSectionParam) handledSectionDeepLinkRef.current = '';
      return;
    }
    const sectionTargetMap: Record<string, string> = {
      split: 'budget-section-split',
      upcoming: 'budget-section-upcoming',
      trend: 'budget-section-trend',
      goals: 'budget-section-goals',
      recurring: 'budget-section-recurring',
    };
    const elementId = sectionTargetMap[urlSectionParam];
    if (!elementId) return;
    const deepKey = `${location.key}|${activeTab}|${urlSectionParam}`;
    if (handledSectionDeepLinkRef.current === deepKey) return;
    handledSectionDeepLinkRef.current = deepKey;
    flashAndScrollElement(elementId, 'start');
  }, [overview, activeTab, location.key, urlSectionParam, flashAndScrollElement]);

  useEffect(() => {
    if (!overview || !urlEditSplitParam) return;
    setSplitDraft({
      needs: String(budgetSplit.needs),
      wants: String(budgetSplit.wants),
      savings: String(budgetSplit.savings),
    });
    setEditingSplit(true);
    patchSearchParams((next) => {
      if (next.get('tab') && next.get('tab') !== 'overview') {
        next.delete('tab');
      }
      next.delete('editSplit');
    });
    flashAndScrollElement('budget-section-split', 'center');
  }, [overview, urlEditSplitParam, budgetSplit, patchSearchParams, flashAndScrollElement]);

  useEffect(() => {
    if (!overview || !urlEditSalaryParam) return;
    openSalaryModal();
    patchSearchParams((next) => {
      next.delete('editSalary');
    });
  }, [overview, urlEditSalaryParam, openSalaryModal, patchSearchParams]);

  const categoryNamesList = useMemo(() => {
    const names = new Set<string>();
    for (const c of overview?.categories ?? []) names.add(c.name);
    for (const r of overview?.recurringItems ?? []) names.add(r.category);
    names.add('Payroll');
    names.add('Subscriptions');
    names.add('Utilities');
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [overview]);

  const periodBounds = useMemo(
    () => getBudgetPeriodBounds(month, defaultAsOfDate),
    [month, defaultAsOfDate],
  );
  const splitCompactLabel = formatSplitLabel(budgetSplit).replace(/ \/ /g, '/');

  return (
    <div className="stack-lg">
      {/* Page Header + Period Selector */}
      <div className="page-floating-actions-bar">
        <div className="page-glass-pill">
          <div className="budget-month-nav" role="group" aria-label="Budget period selector">
            <button
              type="button"
              className="btn btn-secondary btn-sm btn-icon"
              onClick={() => handleSelectMonth(shiftBudgetPeriod(month, -1))}
              aria-label={
                parseCustomRangePeriod(month)
                  ? 'Previous period'
                  : isYearlyPeriod(month) || isYtdPeriod(month)
                    ? 'Previous year'
                    : 'Previous month'
              }
              title={
                parseCustomRangePeriod(month)
                  ? 'Previous period'
                  : isYearlyPeriod(month) || isYtdPeriod(month)
                    ? 'Previous year'
                    : 'Previous month'
              }
            >
              <ChevronLeft size={16} />
            </button>
            <MonthYearPopover
              value={month}
              currentYear={Number(defaultAsOfDate.slice(0, 4)) || undefined}
              currentMonth={defaultMonth}
              onSelectPeriod={handleSelectMonth}
              ariaLabel="Select budget month, year, range, or YTD"
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm btn-icon"
              onClick={() => handleSelectMonth(shiftBudgetPeriod(month, 1))}
              aria-label={
                parseCustomRangePeriod(month)
                  ? 'Next period'
                  : isYearlyPeriod(month) || isYtdPeriod(month)
                    ? 'Next year'
                    : 'Next month'
              }
              title={
                parseCustomRangePeriod(month)
                  ? 'Next period'
                  : isYearlyPeriod(month) || isYtdPeriod(month)
                    ? 'Next year'
                    : 'Next month'
              }
            >
              <ChevronRight size={16} />
            </button>
          </div>

          {month !== defaultMonth ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                handleSelectMonth(defaultMonth);
                setSelectedDate(defaultAsOfDate);
              }}
            >
              Reset to {formatDate(defaultMonth, 'short')}
            </button>
          ) : null}
        </div>
      </div>

      <div className="page-header page-header--glass">
        <div className="page-header-copy">
          <div className="page-title-row">
            <PageBackButton />
            <h1 className="page-title">Budget</h1>
          </div>
          <p className="page-subtitle">
            Paycheque deductions, {splitCompactLabel} allocation, category pacing for{' '}
            <span className="font-mono">{formatBudgetPeriodLabel(month)}</span>
            , recurring bills, and savings goals.
          </p>
        </div>
      </div>

      <div className="budget-phase-tabs" role="tablist" aria-label="Budget sections">
        {BUDGET_TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`budget-phase-tab${isActive ? ' is-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {error ? (
        <div className="card">
          <div className="card-body row-between row-wrap">
            <span className="text-negative">{error}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void loadBudgetData(month, true)}
            >
              Retry
            </button>
          </div>
        </div>
      ) : null}

      {loading && !overview ? (
        <div className="stack-md">
          <div className="kpi-grid">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="kpi-card">
                <div className="skeleton-block" style={{ height: 14, width: '50%' }} />
                <div className="skeleton-block" style={{ height: 28, width: '75%' }} />
                <div className="skeleton-block" style={{ height: 14, width: '60%' }} />
              </div>
            ))}
          </div>
          <div className="card">
            <div className="card-body">
              <div className="skeleton-block" style={{ height: 180, width: '100%' }} />
            </div>
          </div>
        </div>
      ) : overview ? (
        <>
          {activeTab === 'overview' ? (
          <>
          <ReadyToAssignBar
            readyToAssignCad={overview.readyToAssignCad ?? round2(overview.monthlyNetIncomeCad - totalBudgeted)}
            totalAssignedCad={overview.totalAssignedCad ?? totalBudgeted}
            monthlyNetIncomeCad={overview.monthlyNetIncomeCad}
            totalRolloverInCad={overview.totalRolloverInCad ?? 0}
            overspentCategories={overspentCategories}
            onOpenMoveMoney={openMoveMoneyModal}
            onCoverOverspending={openCoverOverspendingModal}
          />
          {/* First-Glance Budget Pace Slider */}
          {(() => {
            const customRange = parseCustomRangePeriod(month);
            const isYtd = !customRange && isYtdPeriod(month);
            const isYearly = !customRange && isYearlyPeriod(month);
            const expectedSpend = round2(totalBudgeted * monthPacing.elapsedRatio);
            const paceDelta = round2(totalSpent - expectedSpend);
            const isOverPace =
              totalBudgeted > 0 ? totalSpent > expectedSpend + 0.005 : totalSpent > 0;
            const toneClass = isOverPace ? 'is-over' : 'is-under';
            const spentTrackPct =
              totalBudgeted > 0
                ? Math.min(100, Math.max(0, (totalSpent / totalBudgeted) * 100))
                : totalSpent > 0
                  ? 100
                  : 0;
            const expectedTrackPct = Math.min(100, Math.max(0, monthPacing.elapsedPct));
            const tagAnchorPct = Math.min(88, Math.max(12, expectedTrackPct));
            const remainingBudget = round2(totalBudgeted - totalSpent);
            const hasAnyOverCategory = overview.categories.some((c) => c.remainingCad < 0);

            const periodDayLabel = customRange
              ? `Custom range · ${customRange.days} ${customRange.days === 1 ? 'day' : 'days'}`
              : isYtd
                ? `Year-to-date · Day ${monthPacing.dayOfMonth} of ${monthPacing.daysInMonth}`
                : monthPacing.state === 'current'
                  ? `Day ${monthPacing.dayOfMonth} of ${monthPacing.daysInMonth} (${Math.round(monthPacing.elapsedRatio * 100)}%)`
                  : monthPacing.state === 'past'
                    ? isYearly
                      ? `Full year ${month}`
                      : `${formatDate(month, 'long')} complete`
                    : isYearly
                      ? `Upcoming year ${month}`
                      : `${formatDate(month, 'long')} upcoming`;

            const monthOpt = month !== defaultMonth ? month : undefined;

            return (
              <section className="budget-pace-hero" aria-label="Budget pacing at a glance">
                <div className="budget-pace-header">
                  <div className="budget-pace-title-wrap">
                    <span className="budget-pace-eyebrow">
                      Budget Pace · {periodDayLabel}
                    </span>
                    <div className="budget-pace-headline">
                      <span className={`budget-pace-amount ${toneClass}`}>
                        <MoneyText amount={totalSpent} />
                      </span>
                      <span className="budget-pace-of">
                        spent of <MoneyText amount={totalBudgeted} /> budgeted (
                        {formatPct(budgetUtilizationPct, false, 1)})
                      </span>
                    </div>
                  </div>
                  <Link
                    to={buildBudgetHref({
                      tab: 'categories',
                      month: monthOpt,
                      ...(isOverPace ? { status: 'over' } : {}),
                    })}
                    className={`budget-pace-pill is-clickable ${toneClass}`}
                    title={isOverPace ? 'View over-budget categories' : 'View category budgets'}
                  >
                    {isOverPace ? (
                      <>
                        <MoneyText amount={Math.abs(paceDelta)} /> over pace
                      </>
                    ) : (
                      <>
                        <MoneyText amount={Math.abs(paceDelta)} /> under pace
                      </>
                    )}
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </Link>
                </div>

                <div className="budget-pace-slider-wrap">
                  <div
                    className="budget-pace-expected-tag"
                    style={{ left: `${tagAnchorPct}%` }}
                  >
                    Expected: <MoneyText amount={expectedSpend} />
                  </div>
                  <div
                    className="budget-pace-track"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={totalBudgeted}
                    aria-valuenow={totalSpent}
                    aria-label="Budget spending vs expected pace"
                  >
                    <div
                      className={`budget-pace-fill ${toneClass}`}
                      style={{ width: `${spentTrackPct}%` }}
                    />
                    {totalBudgeted > 0 ? (
                      <div
                        className="budget-pace-marker"
                        style={{ left: `${expectedTrackPct}%` }}
                        title={`Expected spend by ${periodDayLabel}: $${expectedSpend.toFixed(2)}`}
                      />
                    ) : null}
                    <div
                      className={`budget-pace-thumb ${toneClass}`}
                      style={{ left: `${spentTrackPct}%` }}
                      title={`Actual spend: $${totalSpent.toFixed(2)} (${formatPct(budgetUtilizationPct, false, 1)})`}
                    />
                  </div>
                  <div className="budget-pace-scale">
                    <span>$0</span>
                    <span>
                      {monthPacing.state === 'current'
                        ? `Expected by day ${monthPacing.dayOfMonth}: `
                        : 'Target: '}
                      <MoneyText amount={expectedSpend} />
                    </span>
                    <span>
                      <MoneyText amount={totalBudgeted} />
                    </span>
                  </div>
                </div>

                <div className="budget-pace-metrics">
                  <Link
                    to={buildTransactionsHref({
                      from: periodBounds.from,
                      to: periodBounds.to,
                      includeTransfers: false,
                    })}
                    className="budget-pace-metric is-clickable"
                    title="Inspect transactions in this period"
                  >
                    <span className="budget-pace-metric-top">
                      <span className="budget-pace-metric-label">Actual Spent</span>
                      <ArrowUpRight size={13} className="text-muted" aria-hidden="true" />
                    </span>
                    <span className="budget-pace-metric-val">
                      <MoneyText amount={totalSpent} />
                    </span>
                  </Link>
                  <Link
                    to={buildBudgetHref({ tab: 'categories', month: monthOpt })}
                    className="budget-pace-metric is-clickable"
                    title="Edit category budget limits"
                  >
                    <span className="budget-pace-metric-top">
                      <span className="budget-pace-metric-label">
                        {monthPacing.state === 'current'
                          ? `Expected (Day ${monthPacing.dayOfMonth})`
                          : 'Budget Target'}
                      </span>
                      <ArrowUpRight size={13} className="text-muted" aria-hidden="true" />
                    </span>
                    <span className="budget-pace-metric-val">
                      <MoneyText amount={expectedSpend} />
                    </span>
                  </Link>
                  <Link
                    to={buildBudgetHref({
                      tab: 'categories',
                      month: monthOpt,
                      ...(remainingBudget < 0 || hasAnyOverCategory ? { status: 'over' } : {}),
                    })}
                    className="budget-pace-metric is-clickable"
                    title={
                      remainingBudget < 0 || hasAnyOverCategory
                        ? 'Review over-limit categories'
                        : 'View category remaining room'
                    }
                  >
                    <span className="budget-pace-metric-top">
                      <span className="budget-pace-metric-label">
                        {remainingBudget >= 0 ? 'Remaining' : 'Over Budget'}
                      </span>
                      <ArrowUpRight size={13} className="text-muted" aria-hidden="true" />
                    </span>
                    <span className="budget-pace-metric-val">
                      <MoneyText amount={Math.abs(remainingBudget)} />
                    </span>
                  </Link>
                </div>
              </section>
            );
          })()}

          {/* Top KPI Row */}
          {(() => {
            const customRange = parseCustomRangePeriod(month);
            const isYtd = !customRange && isYtdPeriod(month);
            const isYearly = !customRange && isYearlyPeriod(month);
            const salaryMultiplier = getPeriodLimitMultiplier(month, defaultAsOfDate);
            const expectedNetForPeriod = round2(salarySummary.monthlyNetCad * salaryMultiplier);
            const expectedGrossForPeriod = round2(salarySummary.monthlyGrossCad * salaryMultiplier);
            const monthOpt = month !== defaultMonth ? month : undefined;

            return (
              <div className="kpi-grid">
                <KpiCard
                  label={
                    customRange
                      ? 'Range Net Salary'
                      : isYtd
                        ? 'YTD Net Salary'
                        : isYearly
                          ? 'Annual Net Salary'
                          : 'Monthly Net Salary'
                  }
                  amount={expectedNetForPeriod}
                  to={
                    salaryProfile
                      ? buildBudgetHref({ tab: 'salary', month: monthOpt })
                      : undefined
                  }
                  onClick={!salaryProfile ? openSalaryModal : undefined}
                  subtitle={
                    salaryProfile ? (
                      <span>
                        <MoneyText amount={expectedGrossForPeriod} /> gross ·{' '}
                        {getPayFrequencyLabel(salaryProfile.payFrequency)}
                        {salarySummary.monthlyEmployerMatchCad > 0 ? ' · Match incl.' : ''}
                      </span>
                    ) : (
                      'Configure in Salary Studio'
                    )
                  }
                />

                <KpiCard
                  label={
                    customRange
                      ? 'Actual Range Income'
                      : isYtd
                        ? 'Actual YTD Income'
                        : isYearly
                          ? 'Actual Year Income'
                          : 'Actual Month Income'
                  }
                  amount={actualIncome}
                  to={buildTransactionsHref({
                    bucket: 'income',
                    from: periodBounds.from,
                    to: periodBounds.to,
                    includeTransfers: false,
                  })}
                  subtitle={
                    expectedNetForPeriod > 0 ? (
                      <span>
                        vs <MoneyText amount={expectedNetForPeriod} /> expected net
                      </span>
                    ) : (
                      `Deposits in ${formatBudgetPeriodLabel(month)}`
                    )
                  }
                />

                <KpiCard
                  label="Budget vs Spent"
                  amount={totalSpent}
                  to={buildBudgetHref({
                    tab: 'categories',
                    month: monthOpt,
                    ...(budgetUtilizationPct > 100 ? { status: 'over' } : {}),
                  })}
                  delta={formatPct(budgetUtilizationPct, false, 1)}
                  deltaTone={
                    budgetUtilizationPct > 100
                      ? 'negative'
                      : budgetUtilizationPct > 88
                        ? 'warning'
                        : 'positive'
                  }
                  deltaLabel="used"
                  subtitle={
                    <span>
                      of <MoneyText amount={totalBudgeted} /> budgeted
                    </span>
                  }
                />

                <KpiCard
                  label="Net Savings & Rate"
                  value={<MoneyText amount={netSavings} signed colorize />}
                  to={buildPlannerHref()}
                  delta={actualIncome > 0 ? formatPct(savingsRatePct, false, 1) : '—'}
                  deltaTone={
                    actualIncome <= 0
                      ? 'neutral'
                      : savingsRatePct >= budgetSplit.savings
                        ? 'positive'
                        : savingsRatePct >= 0
                          ? 'warning'
                          : 'negative'
                  }
                  deltaLabel={actualIncome > 0 ? 'savings rate' : undefined}
                  subtitle={
                    customRange
                      ? `${customRange.from} – ${customRange.to}`
                      : isYtd
                        ? `Jan 1 – ${defaultAsOfDate}`
                        : monthPacing.state === 'current'
                          ? `As of day ${monthPacing.dayOfMonth} of ${monthPacing.daysInMonth}`
                          : isYearly
                            ? `Full year ${month}`
                            : formatDate(month, 'long')
                  }
                />
              </div>
            );
          })()}

          {(() => {
            const audit = overview.auditSummary;
            const buildAuditNavUrl = (tag: 'remove' | 'review' | 'okay') =>
              buildTransactionsHref({
                auditTag: tag,
                from: periodBounds.from,
                to: periodBounds.to,
              });

            const removeCad = audit?.removeCad ?? 0;
            const removeCount = audit?.removeCount ?? 0;
            const reviewCad = audit?.reviewCad ?? 0;
            const reviewCount = audit?.reviewCount ?? 0;
            const projectedAfterCuts = Math.max(0, round2(totalSpent - removeCad));
            const monthOpt = month !== defaultMonth ? month : undefined;

            return (
              <section className="card" aria-label="Next-Month Cuts audit summary">
                <div className="card-body">
                  <div className="row-between row-wrap" style={{ gap: 12 }}>
                    <div className="stack-xs">
                      <span className="micro-label">Next-Month Cuts</span>
                      <span style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
                        {removeCount > 0 || reviewCount > 0 ? (
                          <>
                            Cutting flagged items lowers this period&rsquo;s spending from{' '}
                            <MoneyText amount={totalSpent} /> to{' '}
                            <strong className="text-positive">
                              <MoneyText amount={projectedAfterCuts} />
                            </strong>
                            .
                          </>
                        ) : (
                          <>
                            Tag expenses as Remove or Review in{' '}
                            <Link
                              to={buildTransactionsHref({
                                from: periodBounds.from,
                                to: periodBounds.to,
                              })}
                              className="budget-inline-link"
                              style={{ fontWeight: 600 }}
                            >
                              Transactions
                            </Link>{' '}
                            to track next-month cuts here.
                          </>
                        )}
                      </span>
                      {removeCount > 0 || reviewCount > 0 ? (
                        <div className="budget-cuts-actions">
                          <Link
                            to={buildBudgetHref({
                              tab: 'categories',
                              month: monthOpt,
                              excludeAudit: removeCount > 0 ? 'remove' : 'review',
                            })}
                            className="btn btn-ghost btn-sm"
                            style={{ height: 26, padding: '0 8px', fontSize: '0.75rem' }}
                          >
                            Preview in Categories →
                          </Link>
                          {removeCad > 0 ? (
                            <Link
                              to={buildPlannerHref({ extraSavings: Math.round(removeCad) })}
                              className="btn btn-ghost btn-sm"
                              style={{ height: 26, padding: '0 8px', fontSize: '0.75rem' }}
                            >
                              Model in Planner →
                            </Link>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    <div className="budget-cuts-chips">
                      <div
                        className="audit-hover-anchor"
                        onMouseEnter={() => {
                          setHoveredAuditKey('cuts:remove');
                          if (removeCount > 0) void fetchAuditTransactions('remove', month);
                        }}
                        onMouseLeave={() =>
                          setHoveredAuditKey((prev) => (prev === 'cuts:remove' ? null : prev))
                        }
                        onFocus={() => {
                          setHoveredAuditKey('cuts:remove');
                          if (removeCount > 0) void fetchAuditTransactions('remove', month);
                        }}
                        onBlur={() =>
                          setHoveredAuditKey((prev) => (prev === 'cuts:remove' ? null : prev))
                        }
                      >
                        <Link
                          to={buildAuditNavUrl('remove')}
                          className="budget-cut-chip budget-cut-chip--remove"
                        >
                          <span className="budget-cut-dot" aria-hidden="true" />
                          <span className="budget-cut-label">Remove</span>
                          <span className="budget-cut-amount tabular-nums">
                            <MoneyText amount={removeCad} />
                          </span>
                          <span className="budget-cut-count tabular-nums">{removeCount}</span>
                        </Link>
                        {hoveredAuditKey === 'cuts:remove' && removeCount > 0
                          ? renderAuditHoverPopover('remove', removeCad, removeCount, 'right')
                          : null}
                      </div>

                      <div
                        className="audit-hover-anchor"
                        onMouseEnter={() => {
                          setHoveredAuditKey('cuts:review');
                          if (reviewCount > 0) void fetchAuditTransactions('review', month);
                        }}
                        onMouseLeave={() =>
                          setHoveredAuditKey((prev) => (prev === 'cuts:review' ? null : prev))
                        }
                        onFocus={() => {
                          setHoveredAuditKey('cuts:review');
                          if (reviewCount > 0) void fetchAuditTransactions('review', month);
                        }}
                        onBlur={() =>
                          setHoveredAuditKey((prev) => (prev === 'cuts:review' ? null : prev))
                        }
                      >
                        <Link
                          to={buildAuditNavUrl('review')}
                          className="budget-cut-chip budget-cut-chip--review"
                        >
                          <span className="budget-cut-dot" aria-hidden="true" />
                          <span className="budget-cut-label">Review</span>
                          <span className="budget-cut-amount tabular-nums">
                            <MoneyText amount={reviewCad} />
                          </span>
                          <span className="budget-cut-count tabular-nums">{reviewCount}</span>
                        </Link>
                        {hoveredAuditKey === 'cuts:review' && reviewCount > 0
                          ? renderAuditHoverPopover('review', reviewCad, reviewCount, 'right')
                          : null}
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            );
          })()}

          <RecommendationsBox
            title="Budget Recommendations"
            subtitle="Granular pacing, limit, and savings adjustments for this month"
            items={buildBudgetRecommendations(
              overview,
              monthPacing,
              salarySummary.monthlyNetCad,
              {
                onQuickEditCategory: (cat) => {
                  setExpandedCategoryId(cat.id);
                  const cacheKey = `${month}:${cat.id}`;
                  if (!categoryTxMap[cacheKey]) {
                    void fetchCategoryExpenses(cat, month);
                  }
                  setInlineLimitId(cat.id);
                  setInlineLimitValue(String(cat.monthlyLimit));
                  patchSearchParams((next) => {
                    next.set('tab', 'categories');
                    next.delete('bucket');
                    next.delete('status');
                    next.delete('search');
                    next.set('categoryId', cat.id);
                    next.delete('editLimit');
                  });
                  flashAndScrollElement(`budget-cat-${cat.id}`, 'center');
                },
                onViewCategoryTransactions: (categoryName) => {
                  navigate(buildCategoryTransactionsHref(categoryName, month));
                },
                onOpenGoalModal: (goalId) => {
                  const found = overview.savingsGoals.find((g) => g.id === goalId);
                  if (found) openEditGoalModal(found);
                },
                onOpenSalaryModal: openSalaryModal,
                onFilterBucket: (bucket) => {
                  patchSearchParams((next) => {
                    next.set('tab', 'categories');
                    next.set('bucket', bucket);
                  });
                },
                onOpenBill: (billId) => {
                  patchSearchParams((next) => {
                    next.set('tab', 'bills');
                    next.set('billId', billId);
                  });
                },
              },
              { budgetSplit },
            )}
          />

          {/* Needs / Wants / Savings Allocation Split Bar */}
          {(() => {
            const splitLabel = formatSplitLabel(budgetSplit);
            const draftNeeds = Number(splitDraft.needs);
            const draftWants = Number(splitDraft.wants);
            const draftSavings = Number(splitDraft.savings);
            const draftTotal =
              (Number.isFinite(draftNeeds) ? draftNeeds : 0) +
              (Number.isFinite(draftWants) ? draftWants : 0) +
              (Number.isFinite(draftSavings) ? draftSavings : 0);
            const draftValid =
              splitDraft.needs.trim() !== '' &&
              splitDraft.wants.trim() !== '' &&
              splitDraft.savings.trim() !== '' &&
              isValidBudgetSplit({ needs: draftNeeds, wants: draftWants, savings: draftSavings });
            const monthOpt = month !== defaultMonth ? month : undefined;

            const openSplitEditor = () => {
              setSplitDraft({
                needs: String(budgetSplit.needs),
                wants: String(budgetSplit.wants),
                savings: String(budgetSplit.savings),
              });
              setEditingSplit(true);
            };

            const saveSplitEditor = async () => {
              if (!draftValid || savingSplit) return;
              const nextSplit = {
                needs: Math.round(draftNeeds * 10) / 10,
                wants: Math.round(draftWants * 10) / 10,
                savings: Math.round(draftSavings * 10) / 10,
              };
              setSavingSplit(true);
              try {
                await updateBudgetSplit(nextSplit);
                setEditingSplit(false);
                notify(
                  `Updated allocation target to ${nextSplit.needs} / ${nextSplit.wants} / ${nextSplit.savings}.`,
                  'success',
                );
                await loadBudgetData(month);
              } catch {
                // updateBudgetSplit notifies on error
              } finally {
                setSavingSplit(false);
              }
            };

            return (
              <section id="budget-section-split" className="card" aria-labelledby="split-heading">
                <div className="card-header">
                  <div>
                    <h2 id="split-heading" className="card-title title-with-info">
                      <span>{splitLabel} Allocation Split</span>
                      <InfoTooltip
                        ariaLabel="Explain allocation buckets"
                        title={`${splitLabel} Buckets`}
                        items={BUCKET_TOOLTIP_ITEMS}
                      />
                    </h2>
                    <p className="card-subtitle">
                      Actual {formatBudgetPeriodLabel(month)} cash flow allocation against the{' '}
                      {budgetSplit.needs}% Needs, {budgetSplit.wants}% Wants, {budgetSplit.savings}%
                      Savings target.
                    </p>
                  </div>
                  <div className="row-sm row-wrap">
                    {actualIncome > 0 ? (
                      <StatusBadge
                        tone={savingsRatePct >= budgetSplit.savings ? 'positive' : 'neutral'}
                        label={`${formatPct(savingsRatePct, false, 1)} saved this month`}
                      />
                    ) : null}
                    {!editingSplit ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={openSplitEditor}
                      >
                        <Pencil size={13} />
                        <span>Edit Split</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="card-body">
                  {editingSplit ? (
                    <div className="split-editor-bar" role="group" aria-label="Edit target split">
                      <div className="split-editor-fields">
                        <label className="split-editor-field">
                          <span className="micro-label">Needs %</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={1}
                            className="input input-sm tabular-nums"
                            value={splitDraft.needs}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) =>
                              setSplitDraft((prev) => ({ ...prev, needs: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && draftValid) {
                                e.preventDefault();
                                void saveSplitEditor();
                              } else if (e.key === 'Escape') {
                                setEditingSplit(false);
                              }
                            }}
                          />
                        </label>
                        <label className="split-editor-field">
                          <span className="micro-label">Wants %</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={1}
                            className="input input-sm tabular-nums"
                            value={splitDraft.wants}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) =>
                              setSplitDraft((prev) => ({ ...prev, wants: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && draftValid) {
                                e.preventDefault();
                                void saveSplitEditor();
                              } else if (e.key === 'Escape') {
                                setEditingSplit(false);
                              }
                            }}
                          />
                        </label>
                        <label className="split-editor-field">
                          <span className="micro-label">Savings %</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={1}
                            className="input input-sm tabular-nums"
                            value={splitDraft.savings}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) =>
                              setSplitDraft((prev) => ({ ...prev, savings: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && draftValid) {
                                e.preventDefault();
                                void saveSplitEditor();
                              } else if (e.key === 'Escape') {
                                setEditingSplit(false);
                              }
                            }}
                          />
                        </label>
                        <span
                          className={`split-editor-total tabular-nums ${draftValid ? 'is-valid' : 'is-invalid'}`}
                        >
                          Total: {Math.round(draftTotal * 10) / 10}%
                        </span>
                      </div>

                      <div className="split-editor-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            setSplitDraft({
                              needs: String(DEFAULT_BUDGET_SPLIT.needs),
                              wants: String(DEFAULT_BUDGET_SPLIT.wants),
                              savings: String(DEFAULT_BUDGET_SPLIT.savings),
                            })
                          }
                        >
                          Reset 50/30/20
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setEditingSplit(false)}
                          disabled={savingSplit}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={!draftValid || savingSplit}
                          onClick={() => void saveSplitEditor()}
                        >
                          {savingSplit ? 'Saving…' : 'Save Split'}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <div className="split-tracks">
                    <div className="split-track-row">
                      <span className="split-track-label">Actual Split</span>
                      <div className="split-bar" aria-label={`Actual ${splitLabel} split bar`}>
                        {splitVisualPcts.hasData ? (
                          <>
                            <Link
                              to={buildBudgetHref({
                                tab: 'categories',
                                month: monthOpt,
                                bucket: 'needs',
                              })}
                              className="split-segment split-segment--needs split-segment--interactive"
                              style={{ width: `${splitVisualPcts.needsW}%` }}
                              title={`Needs: ${formatPct(overview.bucketBreakdown.find((b) => b.bucket === 'needs')?.actualPct ?? 0, false, 1)} — Click to view Needs categories`}
                              aria-label="Filter Needs categories"
                            />
                            <Link
                              to={buildBudgetHref({
                                tab: 'categories',
                                month: monthOpt,
                                bucket: 'wants',
                              })}
                              className="split-segment split-segment--wants split-segment--interactive"
                              style={{ width: `${splitVisualPcts.wantsW}%` }}
                              title={`Wants: ${formatPct(overview.bucketBreakdown.find((b) => b.bucket === 'wants')?.actualPct ?? 0, false, 1)} — Click to view Wants categories`}
                              aria-label="Filter Wants categories"
                            />
                            <Link
                              to={buildBudgetHref({
                                tab: 'categories',
                                month: monthOpt,
                                bucket: 'savings',
                              })}
                              className="split-segment split-segment--savings split-segment--interactive"
                              style={{ width: `${splitVisualPcts.savingsW}%` }}
                              title={`Savings: ${formatPct(overview.bucketBreakdown.find((b) => b.bucket === 'savings')?.actualPct ?? 0, false, 1)} — Click to view Savings categories`}
                              aria-label="Filter Savings categories"
                            />
                          </>
                        ) : null}
                      </div>
                    </div>

                    <div className="split-track-row">
                      <span className="split-track-label">{splitLabel} Target</span>
                      <div
                        className="split-bar split-bar--benchmark"
                        aria-label={`Target ${splitLabel} benchmark`}
                      >
                        <div
                          className="split-segment split-segment--needs"
                          style={{ width: `${budgetSplit.needs}%` }}
                        />
                        <div
                          className="split-segment split-segment--wants"
                          style={{ width: `${budgetSplit.wants}%` }}
                        />
                        <div
                          className="split-segment split-segment--savings"
                          style={{ width: `${budgetSplit.savings}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="split-cards-grid">
                    {overview.bucketBreakdown.map((b) => {
                      const targetPct = getBucketTargetPct(budgetSplit, b.bucket);
                      const delta = b.actualPct - targetPct;
                      const isSavings = b.bucket === 'savings';
                      const onBenchmark = isSavings
                        ? b.actualPct >= targetPct
                        : b.actualPct <= targetPct;
                      const tone: StatusTone = !splitVisualPcts.hasData
                        ? 'neutral'
                        : onBenchmark
                          ? 'positive'
                          : Math.abs(delta) <= 8
                            ? 'warning'
                            : 'negative';
                      const bucketHref = buildBudgetHref({
                        tab: 'categories',
                        month: monthOpt,
                        bucket: b.bucket,
                      });
                      const bucketTxHref = buildTransactionsHref({
                        bucket: b.bucket,
                        from: periodBounds.from,
                        to: periodBounds.to,
                        includeTransfers: false,
                      });

                      return (
                        <div
                          key={b.bucket}
                          className="split-bucket-box is-clickable"
                          role="button"
                          tabIndex={0}
                          onClick={() => navigate(bucketHref)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              navigate(bucketHref);
                            }
                          }}
                          aria-label={`View ${getBucketLabel(b.bucket)} categories`}
                        >
                          <div className="row-between">
                            <StatusBadge
                              tone={getBucketTone(b.bucket)}
                              label={getBucketLabel(b.bucket)}
                              dot
                            />
                            <span className="split-bucket-head-right">
                              <span className="micro-label">Target {targetPct}%</span>
                              <Link
                                to={bucketTxHref}
                                className="inline-jump-link"
                                onClick={(e) => e.stopPropagation()}
                                onKeyDown={(e) => e.stopPropagation()}
                                title={`View ${getBucketLabel(b.bucket)} transactions`}
                                aria-label={`View ${getBucketLabel(b.bucket)} transactions`}
                              >
                                <ArrowUpRight size={12} aria-hidden="true" />
                              </Link>
                            </span>
                          </div>

                          <div className="row-between">
                            <span className="split-bucket-pct">
                              {formatPct(b.actualPct, false, 1)}
                            </span>
                            <StatusBadge
                              tone={tone}
                              label={
                                !splitVisualPcts.hasData
                                  ? 'No data'
                                  : onBenchmark
                                    ? isSavings
                                      ? 'At / above target'
                                      : 'Within target'
                                    : `${delta > 0 ? '+' : ''}${delta.toFixed(1)}% vs target`
                              }
                            />
                          </div>

                          <div className="row-between" style={{ fontSize: '0.8125rem' }}>
                            <span className="text-secondary">
                              Actual: <MoneyText amount={b.spentCad} />
                            </span>
                            <span className="text-muted">
                              Budgeted: <MoneyText amount={b.budgetedCad} />
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>
            );
          })()}

          {/* Upcoming Bills (Next 30 Days) */}
          {upcomingBills.items.length > 0 ? (
            <section
              id="budget-section-upcoming"
              className="card upcoming-bills-card"
              aria-labelledby="upcoming-bills-heading"
            >
              <div className="card-header">
                <div>
                  <h2 id="upcoming-bills-heading" className="card-title">
                    Upcoming Bills (Next 30 Days)
                  </h2>
                  <p className="card-subtitle">
                    Chronological view of scheduled recurring expenses and due dates.
                  </p>
                </div>
                <div className="upcoming-bills-summary tabular-nums">
                  {upcomingBills.overdueCount > 0 ? (
                    <StatusBadge
                      tone="negative"
                      label={`${upcomingBills.overdueCount} overdue`}
                      to={buildBudgetHref({
                        tab: 'bills',
                        month: month !== defaultMonth ? month : undefined,
                      })}
                      title="Review overdue recurring bills"
                    />
                  ) : null}
                  <span>
                    Next 7d: <strong><MoneyText amount={upcomingBills.total7d} /></strong>
                  </span>
                  <span>
                    Next 30d: <strong><MoneyText amount={upcomingBills.total30d} /></strong>
                  </span>
                  <Link
                    to={buildBudgetHref({
                      tab: 'bills',
                      month: month !== defaultMonth ? month : undefined,
                    })}
                    className="btn btn-ghost btn-sm"
                  >
                    Manage Bills →
                  </Link>
                </div>
              </div>
              <div className="card-body">
                <div className="upcoming-bills-grid">
                  {upcomingBills.items.map((bill) => {
                    const isOverdue = bill.daysUntil < 0;
                    const isSoon = bill.daysUntil >= 0 && bill.daysUntil <= 7;
                    const badgeLabel = isOverdue
                      ? `Overdue ${Math.abs(bill.daysUntil)}d`
                      : bill.daysUntil === 0
                        ? 'Due today'
                        : `In ${bill.daysUntil}d`;
                    const billHref = buildBudgetHref({
                      tab: 'bills',
                      month: month !== defaultMonth ? month : undefined,
                      billId: bill.id,
                    });
                    return (
                      <div
                        key={bill.id}
                        className={`upcoming-bill-chip is-clickable${isOverdue ? ' is-overdue' : isSoon ? ' is-soon' : ''}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => navigate(billHref)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            navigate(billHref);
                          }
                        }}
                      >
                        <div className="upcoming-bill-main">
                          <span className="upcoming-bill-name" title={bill.name}>
                            {bill.name}
                          </span>
                          <div className="upcoming-bill-meta-row">
                            <span className="upcoming-bill-meta">
                              {formatDate(bill.nextDueDate, 'medium')} · {bill.category}
                            </span>
                            <Link
                              to={buildTransactionsHref({
                                search: bill.merchant || bill.name,
                                includeTransfers: false,
                              })}
                              className="inline-jump-link"
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => e.stopPropagation()}
                              title={`Search transactions for ${bill.merchant || bill.name}`}
                            >
                              Tx <ArrowUpRight size={11} aria-hidden="true" />
                            </Link>
                          </div>
                        </div>
                        <div className="upcoming-bill-right">
                          <span className="upcoming-bill-amount tabular-nums">
                            <MoneyText amount={Math.abs(bill.amount)} />
                          </span>
                          <StatusBadge
                            tone={isOverdue ? 'negative' : isSoon ? 'warning' : 'neutral'}
                            label={badgeLabel}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          ) : null}

          <BudgetSixMonthChart
            id="budget-section-trend"
            data={overview.sixMonthTrend ?? []}
            activeMonth={isSingleMonthPeriod(month) ? month : undefined}
            onSelectMonth={handleSelectMonth}
          />
          </>
          ) : null}

          {/* Monthly Category Budgets */}
          {activeTab === 'categories' ? (
          <div key="tab-categories" className="stack-lg budget-tab-panel">
          <ReadyToAssignBar
            readyToAssignCad={overview.readyToAssignCad ?? round2(overview.monthlyNetIncomeCad - totalBudgeted)}
            totalAssignedCad={overview.totalAssignedCad ?? totalBudgeted}
            monthlyNetIncomeCad={overview.monthlyNetIncomeCad}
            totalRolloverInCad={overview.totalRolloverInCad ?? 0}
            overspentCategories={overspentCategories}
            onOpenMoveMoney={openMoveMoneyModal}
            onCoverOverspending={openCoverOverspendingModal}
          />
          <section className="card" aria-labelledby="categories-heading">
            <div className="card-header">
              <div>
                <h2 id="categories-heading" className="card-title">
                  Monthly Category Budgets
                </h2>
                <p className="card-subtitle">
                  {monthPacing.state === 'current'
                    ? `Vertical tick marks day ${monthPacing.dayOfMonth} of ${monthPacing.daysInMonth} (${Math.round(monthPacing.elapsedRatio * 100)}% of month elapsed). Click any limit to quick-edit.`
                    : monthPacing.state === 'past'
                      ? 'Completed month, showing final utilization against monthly limits. Click any limit to quick-edit.'
                      : 'Upcoming month: click any limit to adjust budget targets ahead of time.'}
                </p>
              </div>

              <div className="row-sm row-wrap">
                <SegmentedControl<CategoryFilter>
                  size="sm"
                  ariaLabel="Filter categories by bucket"
                  value={categoryFilter}
                  onChange={setCategoryFilter}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'needs', label: 'Needs' },
                    { value: 'wants', label: 'Wants' },
                    { value: 'savings', label: 'Savings' },
                  ]}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={openCreateCategoryModal}
                >
                  <Plus size={14} />
                  <span>Add Category</span>
                </button>
              </div>
            </div>

            {((overview.auditSummary?.removeCount ?? 0) > 0 ||
              (overview.auditSummary?.reviewCount ?? 0) > 0 ||
              excludeRemove ||
              excludeReview) ? (
              <div className="budget-preview-strip" role="region" aria-label="Audit preview controls">
                <div className="budget-preview-controls">
                  <span className="budget-preview-label">Preview without:</span>
                  <div
                    className="audit-hover-anchor"
                    onMouseEnter={() => {
                      const count = overview.auditSummary?.removeCount ?? 0;
                      setHoveredAuditKey('preview:remove');
                      if (count > 0) void fetchAuditTransactions('remove', month);
                    }}
                    onMouseLeave={() =>
                      setHoveredAuditKey((prev) => (prev === 'preview:remove' ? null : prev))
                    }
                    onFocus={() => {
                      const count = overview.auditSummary?.removeCount ?? 0;
                      setHoveredAuditKey('preview:remove');
                      if (count > 0) void fetchAuditTransactions('remove', month);
                    }}
                    onBlur={() =>
                      setHoveredAuditKey((prev) => (prev === 'preview:remove' ? null : prev))
                    }
                  >
                    <button
                      type="button"
                      className={`budget-preview-pill is-remove${excludeRemove ? ' is-active' : ''}`}
                      aria-pressed={excludeRemove}
                      onClick={() => toggleExcludeAudit('remove')}
                      disabled={!excludeRemove && (overview.auditSummary?.removeCount ?? 0) === 0}
                    >
                      <span>Remove</span>
                      <span className="budget-preview-pill-meta tabular-nums">
                        <MoneyText amount={overview.auditSummary?.removeCad ?? 0} /> (
                        {overview.auditSummary?.removeCount ?? 0})
                      </span>
                    </button>
                    {hoveredAuditKey === 'preview:remove' &&
                    (overview.auditSummary?.removeCount ?? 0) > 0
                      ? renderAuditHoverPopover(
                          'remove',
                          overview.auditSummary?.removeCad ?? 0,
                          overview.auditSummary?.removeCount ?? 0,
                          'left',
                        )
                      : null}
                  </div>

                  <div
                    className="audit-hover-anchor"
                    onMouseEnter={() => {
                      const count = overview.auditSummary?.reviewCount ?? 0;
                      setHoveredAuditKey('preview:review');
                      if (count > 0) void fetchAuditTransactions('review', month);
                    }}
                    onMouseLeave={() =>
                      setHoveredAuditKey((prev) => (prev === 'preview:review' ? null : prev))
                    }
                    onFocus={() => {
                      const count = overview.auditSummary?.reviewCount ?? 0;
                      setHoveredAuditKey('preview:review');
                      if (count > 0) void fetchAuditTransactions('review', month);
                    }}
                    onBlur={() =>
                      setHoveredAuditKey((prev) => (prev === 'preview:review' ? null : prev))
                    }
                  >
                    <button
                      type="button"
                      className={`budget-preview-pill is-review${excludeReview ? ' is-active' : ''}`}
                      aria-pressed={excludeReview}
                      onClick={() => toggleExcludeAudit('review')}
                      disabled={!excludeReview && (overview.auditSummary?.reviewCount ?? 0) === 0}
                    >
                      <span>Review</span>
                      <span className="budget-preview-pill-meta tabular-nums">
                        <MoneyText amount={overview.auditSummary?.reviewCad ?? 0} /> (
                        {overview.auditSummary?.reviewCount ?? 0})
                      </span>
                    </button>
                    {hoveredAuditKey === 'preview:review' &&
                    (overview.auditSummary?.reviewCount ?? 0) > 0
                      ? renderAuditHoverPopover(
                          'review',
                          overview.auditSummary?.reviewCad ?? 0,
                          overview.auditSummary?.reviewCount ?? 0,
                          'left',
                        )
                      : null}
                  </div>
                </div>

                {excludeRemove || excludeReview ? (
                  <div className="budget-preview-status">
                    <StatusBadge
                      tone="positive"
                      label={`Previewing −$${round2(
                        (excludeRemove ? (overview.auditSummary?.removeCad ?? 0) : 0) +
                          (excludeReview ? (overview.auditSummary?.reviewCad ?? 0) : 0),
                      ).toFixed(2)}`}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ height: 26, padding: '0 8px' }}
                      onClick={resetExcludeAudit}
                    >
                      Reset
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="budget-cat-toolbar" role="region" aria-label="Category search and quick filters">
              <div className="budget-cat-search-wrap">
                <Search size={14} className="budget-cat-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="input input-sm budget-cat-search"
                  placeholder="Search categories…"
                  value={categorySearch}
                  onChange={(e) => setCategorySearch(e.target.value)}
                  aria-label="Search categories"
                />
              </div>

              <div className="budget-status-pills" role="group" aria-label="Filter categories by status">
                {(['all', 'over', 'watch', 'rollover'] as const).map((statusKey) => (
                  <button
                    key={statusKey}
                    type="button"
                    className={`budget-status-pill${categoryStatusFilter === statusKey ? ' is-active' : ''}${statusKey === 'over' ? ' is-over' : statusKey === 'watch' ? ' is-watch' : statusKey === 'rollover' ? ' is-rollover' : ''}`}
                    aria-pressed={categoryStatusFilter === statusKey}
                    onClick={() => setCategoryStatusFilter(statusKey)}
                  >
                    {statusKey === 'all'
                      ? 'All'
                      : statusKey === 'over'
                        ? 'Over'
                        : statusKey === 'watch'
                          ? 'Watch'
                          : 'Rollover'}
                  </button>
                ))}
              </div>

              {isSingleMonthPeriod(month) ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm budget-copy-month-btn"
                  onClick={() => void handleCopyLastMonthLimits()}
                  disabled={copyingLimits}
                  title={`Copy effective limits from ${formatDate(shiftMonthYYYYMM(month, -1), 'short')} to ${formatDate(month, 'short')}`}
                >
                  <Copy size={13} aria-hidden="true" />
                  <span>{copyingLimits ? 'Copying…' : 'Copy Last Month'}</span>
                </button>
              ) : null}
            </div>

            {visibleCategories.length === 0 ? (
              <EmptyState
                compact
                title="No categories in this view"
                description="Add a monthly category budget to track spending limits and month-pacing alerts."
                action={
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={openCreateCategoryModal}
                  >
                    <Plus size={14} />
                    <span>Add Category</span>
                  </button>
                }
              />
            ) : (
              <>
                <div className="budget-categories-list">
                  {visibleCategories.map((cat) => {
                    const customRange = parseCustomRangePeriod(month);
                    const isYtd = !customRange && isYtdPeriod(month);
                    const isYearly = !customRange && isYearlyPeriod(month);
                    const periodLimit = round2(
                      cat.monthlyLimit * getPeriodLimitMultiplier(month, defaultAsOfDate),
                    );
                    const pacingStatus: BudgetPacingStatus =
                      'pacingStatus' in cat &&
                      (cat as Partial<PacingBudgetCategoryStatus>).pacingStatus
                        ? (cat as PacingBudgetCategoryStatus).pacingStatus
                        : computeFallbackPacingStatus(
                            cat.spentCad,
                            periodLimit,
                            monthPacing.elapsedRatio,
                          );
                    const statusDisplay = getCategoryStatusDisplay(
                      cat.spentCad,
                      periodLimit,
                      cat.utilizationPct,
                      pacingStatus,
                    );
                    const fillWidth = Math.min(100, Math.max(0, cat.utilizationPct));
                    const isInlineEditing = inlineLimitId === cat.id;
                    const isExpanded = expandedCategoryId === cat.id;
                    const catTxEntry = categoryTxMap[`${month}:${cat.id}`];
                    const showPacingTick =
                      statusDisplay.showTick &&
                      monthPacing.elapsedRatio > 0 &&
                      monthPacing.elapsedRatio < 1;
                    const expectedPaceCad = showPacingTick
                      ? round2(periodLimit * monthPacing.elapsedRatio)
                      : 0;
                    const paceDeltaCad = showPacingTick ? round2(cat.spentCad - expectedPaceCad) : 0;

                    const isSubcategory = Boolean(cat.parentId);
                    const catTxHref = buildCategoryTransactionsHref(cat, month);
                    const baselineCatSpent =
                      baselineSpent.key === `${month}|${workspace}`
                        ? baselineSpent.map[cat.id]
                        : undefined;
                    const auditDelta =
                      (excludeRemove || excludeReview) && baselineCatSpent !== undefined
                        ? round2(baselineCatSpent - cat.spentCad)
                        : 0;
                    const isAuditReduced = auditDelta > 0.005;

                    return (
                      <div
                        key={cat.id}
                        id={`budget-cat-${cat.id}`}
                        className={`budget-cat-row${isSubcategory ? ' budget-cat-row--sub' : ''}${isExpanded ? ' is-expanded' : ''}${statusDisplay.isNoLimit ? ' is-no-limit' : ''}${isAuditReduced ? ' is-audit-reduced' : ''}${isAuditReduced && auditToggleFlash ? ' is-audit-flashing' : ''}`}
                      >
                        <div className="budget-cat-top">
                          <button
                            type="button"
                            className="budget-cat-identity budget-cat-toggle"
                            onClick={() => toggleCategoryExpand(cat)}
                            aria-expanded={isExpanded}
                            aria-controls={`budget-cat-expenses-${cat.id}`}
                          >
                            <span className="budget-cat-chevron" aria-hidden="true">
                              {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                            </span>
                            <span
                              className="budget-cat-dot"
                              style={{ backgroundColor: cat.color || 'var(--accent-primary)' }}
                              aria-hidden="true"
                            />
                            <span className="budget-cat-name">{cat.name}</span>
                            <StatusBadge
                              tone={getBucketTone(cat.bucket)}
                              label={getBucketLabel(cat.bucket)}
                            />
                            {cat.hasLimitOverride ? (
                              <span
                                className="budget-saved-pill"
                                title={`Custom limit saved for ${formatDate(month, 'short')}`}
                              >
                                Saved
                              </span>
                            ) : null}
                            {isAuditReduced ? (
                              <span
                                className="budget-audit-delta-pill"
                                title="Spending reduction from excluded audit items"
                              >
                                −${auditDelta.toFixed(2)}
                              </span>
                            ) : null}
                            {cat.momDeltaPct !== null &&
                            cat.momDeltaPct !== undefined &&
                            Number.isFinite(cat.momDeltaPct) ? (
                              <span
                                className={`budget-mom-pill${cat.momDeltaPct > 0 ? ' is-up' : cat.momDeltaPct < 0 ? ' is-down' : ''}`}
                                title="Change vs previous month spending"
                              >
                                {cat.momDeltaPct > 0 ? '▲' : cat.momDeltaPct < 0 ? '▼' : '·'}{' '}
                                {Math.abs(cat.momDeltaPct).toFixed(0)}%
                              </span>
                            ) : null}
                          </button>

                          <div className="budget-cat-numbers">
                            <span style={{ fontSize: '0.875rem' }}>
                              <MoneyText amount={cat.spentCad} />{' '}
                              <span className="text-muted">of</span>{' '}
                            </span>

                            {isInlineEditing ? (
                              <div className="budget-inline-edit">
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  className="input input-sm budget-inline-input"
                                  value={inlineLimitValue}
                                  onChange={(e) => setInlineLimitValue(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void commitInlineLimitEdit(cat.id);
                                    } else if (e.key === 'Escape') {
                                      cancelInlineLimitEdit();
                                    }
                                  }}
                                  aria-label={`Monthly limit for ${cat.name}`}
                                  autoFocus
                                  onFocus={(e) => e.currentTarget.select()}
                                  disabled={savingInlineId === cat.id}
                                />
                                <button
                                  type="button"
                                  className="btn btn-primary btn-icon btn-sm"
                                  onClick={() => void commitInlineLimitEdit(cat.id)}
                                  disabled={savingInlineId === cat.id}
                                  aria-label="Save limit"
                                >
                                  <Check size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  onClick={cancelInlineLimitEdit}
                                  disabled={savingInlineId === cat.id}
                                  aria-label="Cancel limit edit"
                                >
                                  <X size={14} />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                className="budget-limit-btn"
                                onClick={() => startInlineLimitEdit(cat)}
                                title={
                                  customRange
                                    ? `Pro-rated limit for ${customRange.days} days (${cat.monthlyLimit}/mo). Click to edit monthly limit.`
                                    : isYtd
                                      ? `Pro-rated YTD limit based on ${cat.monthlyLimit}/mo. Click to edit monthly limit.`
                                      : isYearly
                                        ? `Annual limit (${cat.monthlyLimit}/mo × 12). Click to edit monthly limit.`
                                        : 'Click to quick-edit monthly limit'
                                }
                              >
                                <MoneyText amount={periodLimit} />
                                <Pencil size={12} className="text-muted" />
                              </button>
                            )}

                            <span className="budget-status-slot">
                              <StatusBadge
                                tone={statusDisplay.tone}
                                label={statusDisplay.label}
                                to={catTxHref}
                                title={`View ${cat.name} transactions`}
                              />
                            </span>

                            <div className="row-sm" style={{ gap: 2 }}>
                              {!isSubcategory ? (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  onClick={() => openCreateSubcategoryModal(cat)}
                                  aria-label={`Add subcategory to ${cat.name}`}
                                  title="Add subcategory"
                                >
                                  <Plus size={14} />
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="btn btn-ghost btn-icon btn-sm"
                                onClick={() => openEditCategoryModal(cat)}
                                aria-label={`Edit ${cat.name}`}
                                title="Edit category"
                              >
                                <Pencil size={14} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-icon btn-sm text-negative"
                                onClick={() =>
                                  setDeleteTarget({ kind: 'category', id: cat.id, name: cat.name })
                                }
                                aria-label={`Delete ${cat.name}`}
                                title="Delete category"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>
                        </div>

                        <div
                          className="budget-progress-wrap is-clickable"
                          role="button"
                          tabIndex={0}
                          aria-expanded={isExpanded}
                          onClick={() => toggleCategoryExpand(cat)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              toggleCategoryExpand(cat);
                            }
                          }}
                          title={isExpanded ? 'Hide monthly expenses' : 'Show monthly expenses'}
                        >
                          <div className="progress-track budget-progress-track">
                            <div
                              className="progress-fill budget-progress-fill"
                              style={{
                                width: `${fillWidth}%`,
                                backgroundColor:
                                  periodLimit > 0 && cat.spentCad > periodLimit
                                    ? 'var(--negative)'
                                    : cat.color || 'var(--accent-primary)',
                              }}
                            />
                          </div>
                          {showPacingTick ? (
                            <span
                              className="budget-pacing-tick"
                              style={{ left: `${monthPacing.elapsedPct}%` }}
                              title={`Expected pace: Day ${monthPacing.dayOfMonth} of ${monthPacing.daysInMonth} (${Math.round(monthPacing.elapsedRatio * 100)}%)`}
                              aria-hidden="true"
                            />
                          ) : null}
                        </div>

                        <div
                          className="budget-cat-meta is-clickable"
                          role="button"
                          tabIndex={0}
                          aria-expanded={isExpanded}
                          onClick={() => toggleCategoryExpand(cat)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              toggleCategoryExpand(cat);
                            }
                          }}
                        >
                          <span className="budget-cat-meta-left tabular-nums">
                            {cat.monthlyLimit > 0
                              ? `${formatPct(cat.utilizationPct, false, 0)} utilized`
                              : 'No limit configured'}
                            {showPacingTick && Math.abs(paceDeltaCad) >= 0.5 ? (
                              <span
                                className={`budget-cat-pace-delta ${paceDeltaCad > 0 ? 'is-ahead' : 'is-under'}`}
                              >
                                · <MoneyText amount={Math.abs(paceDeltaCad)} />{' '}
                                {paceDeltaCad > 0 ? 'ahead of pace' : 'under pace'}
                              </span>
                            ) : null}
                            <button
                              type="button"
                              className={`rollover-toggle-btn${cat.rolloverEnabled ? ' is-active' : ''}`}
                              disabled={togglingRolloverId === cat.id}
                              aria-pressed={Boolean(cat.rolloverEnabled)}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleToggleCategoryRollover(cat);
                              }}
                              onKeyDown={(e) => e.stopPropagation()}
                              title={
                                cat.rolloverEnabled
                                  ? 'Rollover enabled: positive surplus carries into next month'
                                  : 'Enable opt-in rollover for positive surplus'
                              }
                            >
                              <RotateCcw size={11} aria-hidden="true" />
                              <span>{cat.rolloverEnabled ? 'Rollover On' : 'Rollover'}</span>
                            </button>
                            {(cat.rolloverInCad ?? 0) > 0 ? (
                              <span
                                className="rollover-in-pill"
                                title="Rolled over from prior month surplus"
                              >
                                +<MoneyText amount={cat.rolloverInCad ?? 0} /> rollover
                              </span>
                            ) : null}
                          </span>
                          <span>
                            {(() => {
                              const avail = cat.availableCad ?? cat.remainingCad;
                              return avail >= 0 ? (
                                <>
                                  <MoneyText amount={avail} className="text-positive" />{' '}
                                  <span className="text-muted">available</span>
                                </>
                              ) : (
                                <>
                                  <MoneyText
                                    amount={Math.abs(avail)}
                                    className="text-negative"
                                  />{' '}
                                  <span className="text-negative">overspent</span>
                                </>
                              );
                            })()}
                          </span>
                        </div>

                        {isExpanded ? (
                          <div
                            id={`budget-cat-expenses-${cat.id}`}
                            className="budget-cat-expenses"
                          >
                            <div className="budget-cat-expenses-header">
                              <span className="micro-label">
                                {customRange
                                  ? `${customRange.from} – ${customRange.to} expenses`
                                  : isYtd
                                    ? `${month.slice(0, 4)} YTD expenses`
                                    : isYearly
                                      ? `${month} expenses`
                                      : 'Monthly expenses'}
                                {catTxEntry && !catTxEntry.loading && !catTxEntry.error
                                  ? ` (${catTxEntry.totalCount})`
                                  : ''}
                              </span>
                              <Link
                                to={catTxHref}
                                className="btn btn-ghost btn-sm"
                                style={{ height: 26, fontSize: '0.75rem', padding: '0 8px' }}
                              >
                                View in Transactions →
                              </Link>
                            </div>

                            {!catTxEntry || catTxEntry.loading ? (
                              <div className="budget-cat-expenses-state">Loading expenses…</div>
                            ) : catTxEntry.error ? (
                              <div className="budget-cat-expenses-state text-negative">
                                {catTxEntry.error}
                              </div>
                            ) : catTxEntry.items.length === 0 ? (
                              <div className="budget-cat-expenses-state">
                                No expenses in {cat.name} for this period.
                              </div>
                            ) : (
                              <div className="budget-cat-expenses-list">
                                {catTxEntry.items.map((tx) => {
                                  const acct = accountsById[tx.accountId];
                                  const isExcluded =
                                    (excludeRemove && tx.auditTag === 'remove') ||
                                    (excludeReview && tx.auditTag === 'review');
                                  const txHref = buildTransactionHref(tx);
                                  return (
                                    <div
                                      key={tx.id}
                                      className={`budget-cat-expense-row is-clickable${isExcluded ? ' is-excluded' : ''}`}
                                      role="link"
                                      tabIndex={0}
                                      onClick={() => navigate(txHref)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                          e.preventDefault();
                                          navigate(txHref);
                                        }
                                      }}
                                    >
                                      <div className="budget-cat-expense-main">
                                        <div className="budget-cat-expense-title-row">
                                          <Link
                                            to={txHref}
                                            className="budget-cat-expense-merchant budget-inline-link"
                                            onClick={(e) => e.stopPropagation()}
                                            onKeyDown={(e) => e.stopPropagation()}
                                          >
                                            {tx.displayMerchant || tx.merchant || tx.description}
                                          </Link>
                                          {tx.auditTag === 'remove' ? (
                                            <StatusBadge tone="negative" label="Remove" />
                                          ) : tx.auditTag === 'review' ? (
                                            <StatusBadge tone="warning" label="Review" />
                                          ) : tx.auditTag === 'okay' ? (
                                            <StatusBadge tone="positive" label="Okay" />
                                          ) : null}
                                        </div>
                                        <span className="budget-cat-expense-meta">
                                          {formatDate(tx.date, 'medium')}
                                          {acct ? (
                                            <>
                                              {' · '}
                                              <Link
                                                to={buildTransactionsHref({ accountId: acct.id })}
                                                className="budget-inline-link"
                                                onClick={(e) => e.stopPropagation()}
                                                onKeyDown={(e) => e.stopPropagation()}
                                              >
                                                {acct.name}
                                              </Link>
                                            </>
                                          ) : null}
                                          {tx.pending ? ' · Pending' : ''}
                                          {isExcluded ? ' · Excluded in preview' : ''}
                                        </span>
                                      </div>
                                      <div className="budget-cat-expense-amount tabular-nums">
                                        <MoneyText
                                          amount={tx.amountCad}
                                          currency="CAD"
                                          signed
                                          colorize
                                        />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                <div className="budget-cat-footer">
                  <span className="text-secondary" style={{ fontWeight: 600 }}>
                    {categoryFilter === 'all'
                      ? 'Total Across Categories'
                      : `${getBucketLabel(categoryFilter)} Subtotal`}
                  </span>
                  <div className="row row-wrap">
                    <Link
                      to={buildTransactionsHref({
                        from: periodBounds.from,
                        to: periodBounds.to,
                        includeTransfers: false,
                        ...(categoryFilter !== 'all' ? { bucket: categoryFilter } : {}),
                      })}
                      className="budget-inline-link text-secondary"
                    >
                      Spent: <MoneyText amount={filteredCategoryTotals.spent} />
                    </Link>
                    <span className="text-secondary">
                      Budgeted: <MoneyText amount={filteredCategoryTotals.budgeted} />
                    </span>
                    <span className="text-secondary">
                      Remaining:{' '}
                      <MoneyText amount={filteredCategoryTotals.remaining} colorize signed />
                    </span>
                  </div>
                </div>
              </>
            )}
          </section>
          <SharedRulesPanel
            categories={categoryNamesList}
            notify={notify}
            onAppliedExisting={async () => {
              await loadBudgetData(month);
              bumpRefresh();
            }}
          />
          </div>
          ) : null}

          {/* Recurring Bills & Subscriptions */}
          {activeTab === 'bills' ? (
          <>
          <UpcomingBillsStrip
            items={upcoming14DaysSummary.items}
            totalCad={upcoming14DaysSummary.totalCad}
            markingPaidId={markingPaidId}
            onMarkPaid={(bill) => void handleMarkRecurringPaid(bill)}
          />
          <section id="budget-section-recurring" className="card" aria-labelledby="recurring-heading">
            <div className="card-header">
              <div>
                <h2 id="recurring-heading" className="card-title">
                  Recurring Bills &amp; Subscriptions
                </h2>
                <p className="card-subtitle">
                  Active monthly commitments:{' '}
                  <MoneyText amount={overview.monthlyRecurringTotalCad} />/mo ·{' '}
                  <MoneyText amount={round2(overview.monthlyRecurringTotalCad * 12)} />/yr annualized
                  {recurringIncomeMonthlyCad > 0 ? (
                    <>
                      {' '}
                      · Recurring income:{' '}
                      <MoneyText amount={recurringIncomeMonthlyCad} className="text-positive" />/mo
                    </>
                  ) : null}
                </p>
              </div>

              <div className="row-sm row-wrap">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleAutoDetectRecurring()}
                  disabled={autoDetecting}
                >
                  <Sparkles size={14} />
                  <span>{autoDetecting ? 'Scanning ledger…' : 'Auto-Detect Recurring'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={openCreateRecurringModal}
                >
                  <Plus size={14} />
                  <span>Add Recurring</span>
                </button>
              </div>
            </div>

            {overview.recurringItems.length === 0 ? (
              <EmptyState
                compact
                title="No recurring bills or subscriptions tracked"
                description="Run Auto-Detect Recurring to scan your transaction history for regular paycheques, rent, utilities, and subscriptions, or add one manually."
                action={
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleAutoDetectRecurring()}
                    disabled={autoDetecting}
                  >
                    <Sparkles size={14} />
                    <span>Auto-Detect Recurring</span>
                  </button>
                }
              />
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Item / Merchant</th>
                      <th>Category</th>
                      <th>Cadence</th>
                      <th>Next Due</th>
                      <th className="num">Amount</th>
                      <th>Status</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.recurringItems.map((item) => {
                      const linkedAccount = item.accountId ? accountsById[item.accountId] : null;
                      const accountHref = linkedAccount
                        ? linkedAccount.accountClass === 'banking' ||
                          linkedAccount.accountClass === 'credit'
                          ? buildBankingHref({ accountId: linkedAccount.id })
                          : buildTransactionsHref({ accountId: linkedAccount.id })
                        : null;
                      const monthOpt = month !== defaultMonth ? month : undefined;
                      return (
                        <tr
                          key={item.id}
                          id={`budget-bill-${item.id}`}
                          className={item.active ? '' : 'recurring-row-inactive'}
                        >
                          <td>
                            <div className="stack-xs">
                              <Link
                                to={buildTransactionsHref({
                                  search: item.merchant || item.name,
                                  includeTransfers: false,
                                })}
                                className="budget-inline-link"
                                style={{ fontWeight: 600 }}
                              >
                                {item.name}
                              </Link>
                              <span className="text-muted" style={{ fontSize: '0.75rem' }}>
                                <Link
                                  to={buildTransactionsHref({
                                    search: item.merchant || item.name,
                                    includeTransfers: false,
                                  })}
                                  className="budget-inline-link"
                                >
                                  {item.merchant}
                                </Link>
                                {linkedAccount && accountHref ? (
                                  <>
                                    {' · '}
                                    <Link to={accountHref} className="budget-inline-link">
                                      {linkedAccount.name}
                                    </Link>
                                  </>
                                ) : null}
                                {item.autoDetected ? ' · Auto-detected' : ''}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="row-sm">
                              <Link
                                to={buildBudgetHref({
                                  tab: 'categories',
                                  month: monthOpt,
                                  search: item.category,
                                })}
                                className="budget-inline-link"
                                style={{ fontSize: '0.8125rem' }}
                              >
                                {item.category}
                              </Link>
                              <StatusBadge
                                tone={item.isIncome ? 'positive' : getBucketTone(item.bucket)}
                                label={item.isIncome ? 'Income' : getBucketLabel(item.bucket)}
                              />
                            </div>
                          </td>
                          <td>
                            <StatusBadge tone="neutral" label={getCadenceLabel(item.cadence)} />
                          </td>
                          <td className="tabular-nums">{formatDate(item.nextDueDate, 'medium')}</td>
                          <td className="num">
                            <MoneyText
                              amount={item.isIncome ? item.amount : -item.amount}
                              signed={item.isIncome}
                              colorize={item.isIncome}
                            />
                          </td>
                          <td>
                            <button
                              type="button"
                              className={`recurring-toggle-btn ${item.active ? 'is-active' : ''}`}
                              onClick={() => void handleToggleRecurringActive(item)}
                              aria-pressed={item.active}
                              title={item.active ? 'Click to pause tracking' : 'Click to resume tracking'}
                            >
                              <span
                                className={`dot-indicator ${
                                  item.active ? 'dot-indicator--positive' : 'dot-indicator--neutral'
                                }`}
                              />
                              <span>{item.active ? 'Active' : 'Paused'}</span>
                            </button>
                          </td>
                          <td className="text-right">
                            <div className="row-sm" style={{ justifyContent: 'flex-end', gap: 4 }}>
                              {item.active && !item.isIncome ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  style={{ height: 26, padding: '0 8px', fontSize: '0.75rem' }}
                                  disabled={markingPaidId === item.id}
                                  onClick={() => void handleMarkRecurringPaid(item)}
                                  title={`Mark ${item.name} paid and advance next due date`}
                                >
                                  <Check size={12} />
                                  <span>{markingPaidId === item.id ? 'Saving…' : 'Mark Paid'}</span>
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="btn btn-ghost btn-icon btn-sm"
                                onClick={() => openEditRecurringModal(item)}
                                aria-label={`Edit ${item.name}`}
                              >
                                <Pencil size={14} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-icon btn-sm text-negative"
                                onClick={() =>
                                  setDeleteTarget({
                                    kind: 'recurring',
                                    id: item.id,
                                    name: item.name,
                                  })
                                }
                                aria-label={`Delete ${item.name}`}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Savings Goals */}
          <section id="budget-section-goals" className="card" aria-labelledby="goals-heading">
            <div className="card-header">
              <div>
                <h2 id="goals-heading" className="card-title">
                  Savings Goals
                </h2>
                <p className="card-subtitle">
                  Track dedicated reserves, travel funds, and home down payment milestones linked to your accounts.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={openCreateGoalModal}
              >
                <Plus size={14} />
                <span>Add Goal</span>
              </button>
            </div>

            <div className="card-body">
              {overview.savingsGoals.length === 0 ? (
                <EmptyState
                  compact
                  title="No savings goals yet"
                  description="Create a target for your Emergency Fund, travel plans, or FHSA down payment."
                  action={
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={openCreateGoalModal}
                    >
                      <Plus size={14} />
                      <span>Create Savings Goal</span>
                    </button>
                  }
                />
              ) : (
                <div className="budget-goals-grid">
                  {overview.savingsGoals.map((goal) => {
                    const pct =
                      goal.targetAmount > 0
                        ? Math.min(100, (goal.currentAmount / goal.targetAmount) * 100)
                        : 0;
                    const remaining = Math.max(0, round2(goal.targetAmount - goal.currentAmount));
                    const monthsToGoal =
                      remaining <= 0
                        ? 0
                        : goal.monthlyContribution > 0
                          ? Math.ceil(remaining / goal.monthlyContribution)
                          : null;
                    const linkedAcc = goal.linkedAccountId
                      ? accountsById[goal.linkedAccountId]
                      : null;
                    const linkedAccHref = linkedAcc
                      ? linkedAcc.accountClass === 'investment'
                        ? buildInvestmentsHref({ accountId: linkedAcc.id })
                        : linkedAcc.accountClass === 'banking' ||
                            linkedAcc.accountClass === 'credit'
                          ? buildBankingHref({ accountId: linkedAcc.id })
                          : buildAccountsHref({ accountId: linkedAcc.id })
                      : undefined;

                    return (
                      <article key={goal.id} id={`budget-goal-${goal.id}`} className="goal-card">
                        <div className="stack-sm">
                          <div className="goal-card-header">
                            <div className="stack-xs">
                              <h3 className="goal-card-title">{goal.name}</h3>
                              <div className="row-sm row-wrap">
                                {linkedAcc ? (
                                  <StatusBadge
                                    tone="neutral"
                                    label={linkedAcc.name}
                                    to={linkedAccHref}
                                    title={`Open ${linkedAcc.name}`}
                                  />
                                ) : (
                                  <StatusBadge
                                    tone="neutral"
                                    label="Unlinked"
                                    onClick={() => openEditGoalModal(goal)}
                                    title="Link an account to this goal"
                                  />
                                )}
                              </div>
                            </div>

                            <div className="row-sm" style={{ gap: 2 }}>
                              <button
                                type="button"
                                className="btn btn-ghost btn-icon btn-sm"
                                onClick={() => openEditGoalModal(goal)}
                                aria-label={`Edit ${goal.name}`}
                              >
                                <Pencil size={14} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-icon btn-sm text-negative"
                                onClick={() =>
                                  setDeleteTarget({ kind: 'goal', id: goal.id, name: goal.name })
                                }
                                aria-label={`Delete ${goal.name}`}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>

                          <div className="goal-card-amounts">
                            <span className="goal-card-current">
                              <MoneyText amount={goal.currentAmount} />
                            </span>
                            <span className="text-secondary tabular-nums" style={{ fontSize: '0.8125rem' }}>
                              of <MoneyText amount={goal.targetAmount} /> ({formatPct(pct, false, 0)})
                            </span>
                          </div>

                          <div className="progress-track">
                            <div
                              className="progress-fill is-positive"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>

                        <div className="goal-card-meta">
                          <span>
                            <MoneyText amount={goal.monthlyContribution} />/mo contribution
                          </span>
                          <div className="row-sm row-wrap">
                            {goal.neededThisMonthCad !== undefined && goal.neededThisMonthCad > 0 ? (
                              <span
                                className="goal-needed-pill tabular-nums"
                                title="Monthly contribution needed to hit your target date"
                              >
                                Need <MoneyText amount={goal.neededThisMonthCad} />/mo
                              </span>
                            ) : null}
                            {monthsToGoal === 0 || goal.paceStatus === 'completed' ? (
                              <StatusBadge tone="positive" label="Goal Reached" />
                            ) : goal.paceStatus === 'behind' ? (
                              <StatusBadge tone="warning" label="Behind Pace" />
                            ) : goal.paceStatus === 'ahead' ? (
                              <StatusBadge tone="positive" label="Ahead" />
                            ) : monthsToGoal !== null ? (
                              <strong className="tabular-nums text-primary">
                                ~{formatMonthsToGoal(monthsToGoal)} to goal
                              </strong>
                            ) : (
                              <span className="text-muted">No monthly plan</span>
                            )}
                          </div>
                        </div>

                        {(goal.targetDate || goal.projectedHitDate) ? (
                          <div className="goal-pace-dates text-muted" style={{ fontSize: '0.75rem' }}>
                            {goal.targetDate ? (
                              <span>
                                Target: {formatDate(goal.targetDate, 'medium')} ·{' '}
                                <MoneyText amount={goal.remainingAmountCad ?? remaining} /> left
                              </span>
                            ) : (
                              <span>
                                <MoneyText amount={goal.remainingAmountCad ?? remaining} /> left
                              </span>
                            )}
                            {goal.projectedHitDate ? (
                              <span className="goal-projected-date tabular-nums">
                                Projected: <strong>{formatDate(goal.projectedHitDate, 'medium')}</strong>
                              </span>
                            ) : null}
                          </div>
                        ) : null}

                        {goal.linkedAccountId ? (
                          <>
                            {goal.linkedAccountBalanceCad !== null &&
                            goal.linkedAccountBalanceCad !== undefined ? (
                              <div className="goal-linked-balance tabular-nums">
                                <span>Linked account balance</span>
                                <strong className="text-primary">
                                  <MoneyText amount={goal.linkedAccountBalanceCad} />
                                </strong>
                              </div>
                            ) : null}
                            <div className="goal-sync-controls">
                              <label className="goal-autosync-toggle">
                                <input
                                  type="checkbox"
                                  checked={Boolean(goal.autoSyncBalance)}
                                  disabled={togglingGoalAutoSyncId === goal.id}
                                  onChange={() => void handleToggleGoalAutoSync(goal)}
                                />
                                <span>Auto-sync balance</span>
                              </label>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                style={{ height: 26, padding: '0 8px', fontSize: '0.75rem' }}
                                disabled={syncingGoalId === goal.id}
                                onClick={() => void handleSyncGoalBalance(goal)}
                                title="Sync current amount from linked account balance"
                              >
                                <RefreshCw size={12} />
                                <span>{syncingGoalId === goal.id ? 'Syncing…' : 'Sync now'}</span>
                              </button>
                            </div>
                          </>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
          </>
          ) : null}

          {/* Salary & Paycheque Studio */}
          {activeTab === 'salary' ? (
          <section className="card" aria-labelledby="salary-studio-heading">
            <div className="card-header">
              <div>
                <h2 id="salary-studio-heading" className="card-title">
                  Salary &amp; Paycheque Studio
                </h2>
                <p className="card-subtitle">
                  {salaryProfile
                    ? `${salaryProfile.name} · ${salaryProfile.province} · ${getPayFrequencyLabel(salaryProfile.payFrequency)}`
                    : 'Configure your gross paycheque, tax/statutory deductions, and employer RRSP match.'}
                </p>
              </div>
              <div className="row-sm">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={openSalaryModal}
                >
                  <Pencil size={14} />
                  <span>{salaryProfile ? 'Edit Paycheque' : 'Configure Salary'}</span>
                </button>
              </div>
            </div>

            <div className="card-body">
              {!salaryProfile ? (
                <EmptyState
                  compact
                  title="No salary profile configured yet"
                  description="Add your gross paycheque, Canadian tax and statutory deductions, and employer RRSP match to calculate monthly take-home equivalents."
                  action={
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={openSalaryModal}
                    >
                      <Plus size={14} />
                      <span>Configure Paycheque</span>
                    </button>
                  }
                />
              ) : (
                <div className="salary-studio-grid">
                  {/* Left: Per-pay vs Monthly Equivalency + Composition Bar */}
                  <div className="stack-md">
                    <div className="salary-metrics-grid">
                      <div
                        className="salary-metric-tile is-clickable"
                        role="button"
                        tabIndex={0}
                        onClick={openSalaryModal}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openSalaryModal();
                          }
                        }}
                        title="Click to edit paycheque"
                      >
                        <span className="salary-metric-label">Gross Paycheque</span>
                        <span className="salary-metric-primary">
                          <MoneyText amount={salaryProfile.grossPerPay} />
                        </span>
                        <span className="salary-metric-sub">
                          <MoneyText amount={salarySummary.monthlyGrossCad} /> / mo equiv.
                        </span>
                      </div>

                      <div
                        className="salary-metric-tile salary-metric-tile--highlight is-clickable"
                        role="button"
                        tabIndex={0}
                        onClick={openSalaryModal}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openSalaryModal();
                          }
                        }}
                        title="Click to edit paycheque"
                      >
                        <span className="salary-metric-label">Net Take-Home</span>
                        <span className="salary-metric-primary text-positive">
                          <MoneyText amount={salaryProfile.netPerPay} />
                        </span>
                        <span className="salary-metric-sub">
                          <MoneyText amount={salarySummary.monthlyNetCad} /> / mo (×{' '}
                          {salarySummary.paychecksPerYear}/12)
                        </span>
                        <div className="salary-metric-links">
                          <Link
                            to={buildTransactionsHref({
                              bucket: 'income',
                              from: periodBounds.from,
                              to: periodBounds.to,
                              includeTransfers: false,
                            })}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                          >
                            Income tx <ArrowUpRight size={11} aria-hidden="true" />
                          </Link>
                          <Link
                            to={buildPlannerHref()}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                          >
                            Planner <ArrowUpRight size={11} aria-hidden="true" />
                          </Link>
                        </div>
                      </div>

                      <div
                        className="salary-metric-tile is-clickable"
                        role="button"
                        tabIndex={0}
                        onClick={openSalaryModal}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openSalaryModal();
                          }
                        }}
                        title="Click to edit deductions"
                      >
                        <span className="salary-metric-label">Total Deductions</span>
                        <span className="salary-metric-primary">
                          <MoneyText
                            amount={Math.max(0, salaryProfile.grossPerPay - salaryProfile.netPerPay)}
                          />
                        </span>
                        <span className="salary-metric-sub tabular-nums">
                          <MoneyText amount={salarySummary.monthlyDeductionsCad} /> / mo ·{' '}
                          {formatPct(salarySummary.effectiveDeductionPct, false, 1)} effective
                        </span>
                      </div>

                      <div
                        className="salary-metric-tile is-clickable"
                        role="button"
                        tabIndex={0}
                        onClick={openSalaryModal}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openSalaryModal();
                          }
                        }}
                        title="Click to edit employer RRSP match"
                      >
                        <span className="salary-metric-label">Employer RRSP Match</span>
                        <span className="salary-metric-primary text-benchmark">
                          <MoneyText amount={salaryProfile.employerMatchPerPay} />
                        </span>
                        <span className="salary-metric-sub">
                          <MoneyText amount={salarySummary.monthlyEmployerMatchCad} /> / mo added
                        </span>
                        <div className="salary-metric-links">
                          <Link
                            to={buildAccountsHref({
                              section: 'rooms',
                              room: 'rrsp',
                              hash: 'registered-rooms',
                            })}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                          >
                            RRSP Room <ArrowUpRight size={11} aria-hidden="true" />
                          </Link>
                        </div>
                      </div>
                    </div>

                    <div className="salary-bar-wrap">
                      <div className="row-between">
                        <span className="micro-label">Paycheque Distribution</span>
                        <span className="text-secondary tabular-nums" style={{ fontSize: '0.75rem' }}>
                          {formatPct(salaryBreakdownSegments.netPct, false, 1)} take-home
                        </span>
                      </div>
                      <div
                        className="salary-stack-bar is-clickable"
                        role="button"
                        tabIndex={0}
                        aria-label="Paycheque distribution — click to edit paycheque"
                        onClick={openSalaryModal}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openSalaryModal();
                          }
                        }}
                      >
                        <div
                          className="salary-stack-segment salary-stack-segment--net"
                          style={{ width: `${salaryBreakdownSegments.netPct}%` }}
                          title={`Net Take-Home: ${formatPct(salaryBreakdownSegments.netPct, false, 1)}`}
                        />
                        <div
                          className="salary-stack-segment salary-stack-segment--tax"
                          style={{ width: `${salaryBreakdownSegments.taxPct}%` }}
                          title={`Income Tax: ${formatPct(salaryBreakdownSegments.taxPct, false, 1)}`}
                        />
                        <div
                          className="salary-stack-segment salary-stack-segment--statutory"
                          style={{ width: `${salaryBreakdownSegments.statutoryPct}%` }}
                          title={`Statutory (QPP/CPP, EI, QPIP): ${formatPct(salaryBreakdownSegments.statutoryPct, false, 1)}`}
                        />
                        <div
                          className="salary-stack-segment salary-stack-segment--benefit"
                          style={{ width: `${salaryBreakdownSegments.benefitPct}%` }}
                          title={`Benefits & Other: ${formatPct(salaryBreakdownSegments.benefitPct, false, 1)}`}
                        />
                      </div>
                      <div className="salary-legend">
                        <span className="salary-legend-item">
                          <span className="salary-legend-swatch" style={{ backgroundColor: 'var(--positive)' }} />
                          Net Pay
                        </span>
                        <span className="salary-legend-item">
                          <span className="salary-legend-swatch" style={{ backgroundColor: 'var(--benchmark)' }} />
                          Income Tax
                        </span>
                        <span className="salary-legend-item">
                          <span className="salary-legend-swatch" style={{ backgroundColor: 'var(--warning)' }} />
                          QPP / CPP / EI
                        </span>
                        <span className="salary-legend-item">
                          <span className="salary-legend-swatch" style={{ backgroundColor: 'var(--chart-4)' }} />
                          Benefits
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Right: Deductions Breakdown Table */}
                  <div className="table-wrap">
                    <table className="data-table salary-deductions-table">
                      <thead>
                        <tr>
                          <th>Deduction / Contribution</th>
                          <th>Type</th>
                          <th className="num">Per Pay</th>
                          <th className="num">Monthly Eq.</th>
                        </tr>
                      </thead>
                      <tbody>
                        {salaryProfile.deductions.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="text-muted">
                              No itemized deductions recorded.
                            </td>
                          </tr>
                        ) : (
                          salaryProfile.deductions.map((ded) => {
                            const monthlyEq = round2(
                              ded.amount * (salarySummary.paychecksPerYear / 12),
                            );
                            const isMatch = ded.isEmployerMatch || ded.kind === 'retirement_match';
                            return (
                              <tr
                                key={ded.id}
                                className="is-clickable"
                                tabIndex={0}
                                onClick={openSalaryModal}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    openSalaryModal();
                                  }
                                }}
                                title="Click to edit paycheque deductions"
                              >
                                <td>
                                  <span style={{ fontWeight: 500 }}>{ded.label}</span>
                                </td>
                                <td>
                                  <StatusBadge
                                    tone={isMatch ? 'positive' : 'neutral'}
                                    label={getDeductionKindLabel(ded.kind)}
                                  />
                                </td>
                                <td className="num">
                                  <MoneyText amount={ded.amount} />
                                </td>
                                <td className="num">
                                  <MoneyText amount={monthlyEq} />
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </section>
          ) : null}

        </>
      ) : null}

      {/* Salary & Paycheque Studio Editor Modal */}
      <Modal
        open={salaryModalOpen}
        onClose={() => setSalaryModalOpen(false)}
        title="Salary & Paycheque Studio"
        subtitle="Adjust pay frequency, gross paycheque, Canadian/provincial deductions, and employer RRSP match."
        size="lg"
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setSalaryModalOpen(false)}
              disabled={savingSalary}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="salary-studio-form"
              className="btn btn-primary"
              disabled={savingSalary}
            >
              {savingSalary ? 'Saving…' : 'Save Salary Profile'}
            </button>
          </>
        }
      >
        {salaryDraft && salaryDraftPreview ? (
          <form id="salary-studio-form" className="stack-md" onSubmit={(e) => void handleSaveSalary(e)}>
            {/* Live Preview Strip */}
            <div className="salary-editor-preview">
              <div className="stack-xs">
                <span className="micro-label">Net / Pay</span>
                <span className="text-positive" style={{ fontWeight: 600, fontSize: '1.05rem' }}>
                  <MoneyText amount={salaryDraftPreview.profile.netPerPay} />
                </span>
              </div>
              <div className="stack-xs">
                <span className="micro-label">Monthly Net</span>
                <span style={{ fontWeight: 600, fontSize: '1.05rem' }}>
                  <MoneyText amount={salaryDraftPreview.summary.monthlyNetCad} />
                </span>
              </div>
              <div className="stack-xs">
                <span className="micro-label">Monthly Gross</span>
                <span style={{ fontWeight: 600, fontSize: '1.05rem' }}>
                  <MoneyText amount={salaryDraftPreview.summary.monthlyGrossCad} />
                </span>
              </div>
              <div className="stack-xs">
                <span className="micro-label">Monthly Match</span>
                <span className="text-benchmark" style={{ fontWeight: 600, fontSize: '1.05rem' }}>
                  <MoneyText amount={salaryDraftPreview.summary.monthlyEmployerMatchCad} />
                </span>
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="salary-name" className="field-label">
                  Profile Name
                </label>
                <input
                  id="salary-name"
                  type="text"
                  className="input"
                  value={salaryDraft.name}
                  onChange={(e) => setSalaryDraft({ ...salaryDraft, name: e.target.value })}
                  required
                />
              </div>

              <div className="field">
                <label htmlFor="salary-province" className="field-label">
                  Province / Territory
                </label>
                <select
                  id="salary-province"
                  className="select"
                  value={salaryDraft.province}
                  onChange={(e) => setSalaryDraft({ ...salaryDraft, province: e.target.value })}
                >
                  {PROVINCES.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <span className="field-label">Pay Frequency</span>
              <SegmentedControl<PayFrequency>
                ariaLabel="Pay frequency"
                value={salaryDraft.payFrequency}
                onChange={(freq) => setSalaryDraft({ ...salaryDraft, payFrequency: freq })}
                options={[
                  { value: 'weekly', label: 'Weekly (52)' },
                  { value: 'biweekly', label: 'Bi-weekly (26)' },
                  { value: 'semimonthly', label: 'Semi-monthly (24)' },
                  { value: 'monthly', label: 'Monthly (12)' },
                ]}
              />
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="salary-gross" className="field-label">
                  Gross Per Paycheque (CAD)
                </label>
                <div className="input-group">
                  <span className="input-group-addon">$</span>
                  <input
                    id="salary-gross"
                    type="number"
                    step="0.01"
                    min="0"
                    className="input tabular-nums"
                    value={salaryDraft.grossPerPay}
                    onChange={(e) => setSalaryDraft({ ...salaryDraft, grossPerPay: e.target.value })}
                    required
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="salary-match" className="field-label">
                  Employer RRSP Match Per Pay (CAD)
                </label>
                <div className="input-group">
                  <span className="input-group-addon">$</span>
                  <input
                    id="salary-match"
                    type="number"
                    step="0.01"
                    min="0"
                    className="input tabular-nums"
                    value={salaryDraft.employerMatchPerPay}
                    onChange={(e) =>
                      setSalaryDraft({ ...salaryDraft, employerMatchPerPay: e.target.value })
                    }
                  />
                </div>
              </div>
            </div>

            {/* Deductions Editor */}
            <div className="stack-sm">
              <div className="row-between row-wrap">
                <div>
                  <span className="field-label">Paycheque Deductions (Tax, QPP/CPP, EI, QPIP, Benefits)</span>
                  <div className="field-hint">
                    Click Auto-Calculate Taxes to estimate 2026 CRA &amp; {salaryDraft.province} provincial/territorial deductions while keeping Benefits rows.
                  </div>
                </div>
                <div className="row-sm">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleAutoCalculateDeductions}
                  >
                    <Calculator size={14} />
                    <span>Auto-Calculate Taxes</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleLoadQuebecSampleSalary}
                  >
                    Load QC Sample
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleAddDeductionRow()}
                  >
                    <Plus size={14} />
                    <span>Add Row</span>
                  </button>
                </div>
              </div>

              <div className="salary-preset-bar">
                {DEDUCTION_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => handleAddDeductionRow(preset)}
                  >
                    + {preset.label}
                  </button>
                ))}
              </div>

              <div className="stack-sm">
                {salaryDraft.deductions.map((ded, idx) => (
                  <div key={ded.id} className="salary-deduction-row">
                    <input
                      type="text"
                      className="input input-sm"
                      placeholder="Deduction label"
                      value={ded.label}
                      aria-label={`Deduction ${idx + 1} label`}
                      required
                      onChange={(e) => {
                        const next = [...salaryDraft.deductions];
                        next[idx] = { ...ded, label: e.target.value };
                        setSalaryDraft({ ...salaryDraft, deductions: next });
                      }}
                    />
                    <select
                      className="select select-sm"
                      value={ded.kind}
                      aria-label={`Deduction ${idx + 1} type`}
                      onChange={(e) => {
                        const next = [...salaryDraft.deductions];
                        next[idx] = { ...ded, kind: e.target.value as SalaryDeduction['kind'] };
                        setSalaryDraft({ ...salaryDraft, deductions: next });
                      }}
                    >
                      <option value="tax">Income Tax</option>
                      <option value="statutory">Statutory (QPP/CPP/EI)</option>
                      <option value="benefit">Benefits</option>
                      <option value="other">Other</option>
                    </select>
                    <div className="input-group">
                      <span className="input-group-addon">$</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        className="input input-sm tabular-nums"
                        value={ded.amount}
                        aria-label={`Deduction ${idx + 1} amount`}
                        onChange={(e) => {
                          const next = [...salaryDraft.deductions];
                          next[idx] = { ...ded, amount: e.target.value };
                          setSalaryDraft({ ...salaryDraft, deductions: next });
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm text-negative"
                      onClick={() => {
                        setSalaryDraft({
                          ...salaryDraft,
                          deductions: salaryDraft.deductions.filter((item) => item.id !== ded.id),
                        });
                      }}
                      aria-label={`Remove ${ded.label || 'deduction'}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="subtle-panel row-between row-wrap">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={salaryDraft.autoCalcNet}
                  onChange={(e) =>
                    setSalaryDraft({
                      ...salaryDraft,
                      autoCalcNet: e.target.checked,
                      manualNetPerPay: String(salaryDraftPreview.profile.netPerPay),
                    })
                  }
                />
                <span>Auto-calculate Net Per Pay from Gross minus Deductions</span>
              </label>

              {!salaryDraft.autoCalcNet ? (
                <div className="row-sm">
                  <label htmlFor="salary-net-override" className="field-label">
                    Net Pay:
                  </label>
                  <input
                    id="salary-net-override"
                    type="number"
                    step="0.01"
                    min="0"
                    className="input input-sm tabular-nums"
                    style={{ width: 120 }}
                    value={salaryDraft.manualNetPerPay}
                    onChange={(e) =>
                      setSalaryDraft({ ...salaryDraft, manualNetPerPay: e.target.value })
                    }
                  />
                </div>
              ) : (
                <span className="text-secondary" style={{ fontSize: '0.8125rem' }}>
                  Deductions: <MoneyText amount={salaryDraftPreview.employeeDeductionsPerPay} /> / pay
                </span>
              )}
            </div>
          </form>
        ) : null}
      </Modal>

      {/* Add / Edit Category Modal */}
      <Modal
        open={categoryModal.open}
        onClose={() => setCategoryModal((prev) => ({ ...prev, open: false }))}
        title={
          categoryModal.editingId
            ? categoryModal.parentId
              ? 'Edit Subcategory'
              : 'Edit Budget Category'
            : categoryModal.parentId
              ? 'Add Subcategory'
              : 'Add Budget Category'
        }
        subtitle={
          categoryModal.parentId
            ? 'Nest this subcategory under a main category. Its spending rolls up automatically.'
            : `Assign the category to a ${splitCompactLabel} bucket and set your monthly target limit.`
        }
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setCategoryModal((prev) => ({ ...prev, open: false }))}
              disabled={savingCategory}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="budget-category-form"
              className="btn btn-primary"
              disabled={savingCategory}
            >
              {savingCategory
                ? 'Saving…'
                : categoryModal.editingId
                  ? 'Save Category'
                  : categoryModal.parentId
                    ? 'Create Subcategory'
                    : 'Create Category'}
            </button>
          </>
        }
      >
        <form id="budget-category-form" className="stack-md" onSubmit={(e) => void handleSaveCategory(e)}>
          <div className="field">
            <label htmlFor="cat-name" className="field-label">
              {categoryModal.parentId ? 'Subcategory Name' : 'Category Name'}
            </label>
            <input
              id="cat-name"
              type="text"
              className="input"
              placeholder={
                categoryModal.parentId
                  ? 'e.g., Hydro, Internet, Rent Insurance'
                  : 'e.g., Groceries, Child Care, Travel'
              }
              value={categoryModal.name}
              onChange={(e) => setCategoryModal({ ...categoryModal, name: e.target.value })}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="cat-parent" className="field-label">
              Parent Category (optional)
            </label>
            <select
              id="cat-parent"
              className="select"
              value={categoryModal.parentId ?? ''}
              onChange={(e) => {
                const nextParentId = e.target.value || null;
                const parent = nextParentId
                  ? mainCategories.find((c) => c.id === nextParentId)
                  : undefined;
                setCategoryModal({
                  ...categoryModal,
                  parentId: nextParentId,
                  bucket: parent ? parent.bucket : categoryModal.bucket,
                  color: parent?.color || categoryModal.color,
                });
              }}
            >
              <option value="">None (main category)</option>
              {mainCategories
                .filter((c) => c.id !== categoryModal.editingId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="cat-bucket" className="field-label">
                {splitCompactLabel} Bucket
              </label>
              <select
                id="cat-bucket"
                className="select"
                value={categoryModal.bucket}
                onChange={(e) =>
                  setCategoryModal({
                    ...categoryModal,
                    bucket: e.target.value as TransactionBucket,
                  })
                }
              >
                <option value="needs">Needs ({budgetSplit.needs}%)</option>
                <option value="wants">Wants ({budgetSplit.wants}%)</option>
                <option value="savings">Savings ({budgetSplit.savings}%)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="cat-limit" className="field-label">
                Monthly Limit (CAD)
              </label>
              <div className="input-group">
                <span className="input-group-addon">$</span>
                <input
                  id="cat-limit"
                  type="number"
                  step="0.01"
                  min="0"
                  className="input tabular-nums"
                  value={categoryModal.monthlyLimit}
                  onChange={(e) =>
                    setCategoryModal({ ...categoryModal, monthlyLimit: e.target.value })
                  }
                  required
                />
              </div>
            </div>
          </div>

          <div className="field">
            <span className="field-label">Accent Color</span>
            <div className="color-swatch-picker">
              {CATEGORY_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  className={`color-swatch-btn ${categoryModal.color === swatch ? 'is-selected' : ''}`}
                  style={{ backgroundColor: swatch }}
                  onClick={() => setCategoryModal({ ...categoryModal, color: swatch })}
                  aria-label={`Select color ${swatch}`}
                />
              ))}
            </div>
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={categoryModal.rolloverEnabled}
              onChange={(e) =>
                setCategoryModal({ ...categoryModal, rolloverEnabled: e.target.checked })
              }
            />
            <span>Rollover unused surplus into next month (opt-in)</span>
          </label>
        </form>
      </Modal>

      {/* Add / Edit Recurring Item Modal */}
      <Modal
        open={recurringModal.open}
        onClose={() => setRecurringModal((prev) => ({ ...prev, open: false }))}
        title={recurringModal.editingId ? 'Edit Recurring Item' : 'Add Recurring Bill or Income'}
        subtitle="Track fixed bills, subscriptions, or regular payroll deposits."
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setRecurringModal((prev) => ({ ...prev, open: false }))}
              disabled={savingRecurring}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="recurring-item-form"
              className="btn btn-primary"
              disabled={savingRecurring}
            >
              {savingRecurring
                ? 'Saving…'
                : recurringModal.editingId
                  ? 'Save Changes'
                  : 'Add Recurring Item'}
            </button>
          </>
        }
      >
        <form id="recurring-item-form" className="stack-md" onSubmit={(e) => void handleSaveRecurring(e)}>
          <div className="field">
            <span className="field-label">Flow Type</span>
            <SegmentedControl<'bill' | 'income'>
              ariaLabel="Recurring flow type"
              value={recurringModal.isIncome ? 'income' : 'bill'}
              onChange={(val) =>
                setRecurringModal({
                  ...recurringModal,
                  isIncome: val === 'income',
                  bucket: val === 'income' ? 'income' : recurringModal.bucket === 'income' ? 'needs' : recurringModal.bucket,
                })
              }
              options={[
                { value: 'bill', label: 'Recurring Bill / Expense' },
                { value: 'income', label: 'Recurring Income' },
              ]}
            />
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="rec-name" className="field-label">
                Display Name
              </label>
              <input
                id="rec-name"
                type="text"
                className="input"
                placeholder="e.g., Hydro-Québec"
                value={recurringModal.name}
                onChange={(e) => setRecurringModal({ ...recurringModal, name: e.target.value })}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="rec-merchant" className="field-label">
                Merchant Label
              </label>
              <input
                id="rec-merchant"
                type="text"
                className="input"
                placeholder="e.g., Hydro-Québec"
                value={recurringModal.merchant}
                onChange={(e) =>
                  setRecurringModal({ ...recurringModal, merchant: e.target.value })
                }
              />
            </div>
          </div>

          <div className="grid-3">
            <div className="field">
              <label htmlFor="rec-amount" className="field-label">
                Amount (CAD)
              </label>
              <div className="input-group">
                <span className="input-group-addon">$</span>
                <input
                  id="rec-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="input tabular-nums"
                  value={recurringModal.amount}
                  onChange={(e) =>
                    setRecurringModal({ ...recurringModal, amount: e.target.value })
                  }
                  required
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="rec-cadence" className="field-label">
                Cadence
              </label>
              <select
                id="rec-cadence"
                className="select"
                value={recurringModal.cadence}
                onChange={(e) =>
                  setRecurringModal({
                    ...recurringModal,
                    cadence: e.target.value as RecurringCadence,
                  })
                }
              >
                <option value="weekly">Weekly</option>
                <option value="biweekly">Bi-weekly</option>
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="annual">Annual</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="rec-due" className="field-label">
                Next Due Date
              </label>
              <input
                id="rec-due"
                type="date"
                className="input tabular-nums"
                value={recurringModal.nextDueDate}
                onChange={(e) =>
                  setRecurringModal({ ...recurringModal, nextDueDate: e.target.value })
                }
                required
              />
            </div>
          </div>

          <div className="grid-3">
            <div className="field">
              <label htmlFor="rec-category" className="field-label">
                Category
              </label>
              <input
                id="rec-category"
                type="text"
                list="budget-recurring-categories"
                className="input"
                value={recurringModal.category}
                onChange={(e) =>
                  setRecurringModal({ ...recurringModal, category: e.target.value })
                }
                required
              />
              <datalist id="budget-recurring-categories">
                {categoryNamesList.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>

            <div className="field">
              <label htmlFor="rec-bucket" className="field-label">
                Bucket
              </label>
              <select
                id="rec-bucket"
                className="select"
                value={recurringModal.isIncome ? 'income' : recurringModal.bucket}
                disabled={recurringModal.isIncome}
                onChange={(e) =>
                  setRecurringModal({
                    ...recurringModal,
                    bucket: e.target.value as TransactionBucket,
                  })
                }
              >
                <option value="needs">Needs</option>
                <option value="wants">Wants</option>
                <option value="savings">Savings</option>
                <option value="income">Income</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="rec-account" className="field-label">
                Account (optional)
              </label>
              <select
                id="rec-account"
                className="select"
                value={recurringModal.accountId}
                onChange={(e) =>
                  setRecurringModal({ ...recurringModal, accountId: e.target.value })
                }
              >
                <option value="">None</option>
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={recurringModal.active}
              onChange={(e) =>
                setRecurringModal({ ...recurringModal, active: e.target.checked })
              }
            />
            <span>Active (include in monthly recurring commitment totals)</span>
          </label>
        </form>
      </Modal>

      {/* Add / Edit Savings Goal Modal */}
      <Modal
        open={goalModal.open}
        onClose={() => setGoalModal((prev) => ({ ...prev, open: false }))}
        title={goalModal.editingId ? 'Edit Savings Goal' : 'Create Savings Goal'}
        subtitle="Define your target reserve, monthly contribution pace, and linked account."
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setGoalModal((prev) => ({ ...prev, open: false }))}
              disabled={savingGoal}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="savings-goal-form"
              className="btn btn-primary"
              disabled={savingGoal}
            >
              {savingGoal
                ? 'Saving…'
                : goalModal.editingId
                  ? 'Save Goal'
                  : 'Create Goal'}
            </button>
          </>
        }
      >
        <form id="savings-goal-form" className="stack-md" onSubmit={(e) => void handleSaveGoal(e)}>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="goal-name" className="field-label">
                Goal Name
              </label>
              <input
                id="goal-name"
                type="text"
                className="input"
                placeholder="e.g., Emergency Fund, Japan Trip 2027"
                value={goalModal.name}
                onChange={(e) => setGoalModal({ ...goalModal, name: e.target.value })}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="goal-account" className="field-label">
                Linked Account (optional)
              </label>
              <select
                id="goal-account"
                className="select"
                value={goalModal.linkedAccountId}
                onChange={(e) => {
                  const nextAccId = e.target.value;
                  const nextAcc = nextAccId ? accountsById[nextAccId] : null;
                  setGoalModal({
                    ...goalModal,
                    linkedAccountId: nextAccId,
                    autoSyncBalance: nextAccId ? goalModal.autoSyncBalance : false,
                    currentAmount:
                      nextAccId && goalModal.autoSyncBalance && nextAcc
                        ? String(Math.max(0, round2(nextAcc.totalValueCad)))
                        : goalModal.currentAmount,
                  });
                }}
              >
                <option value="">No linked account</option>
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {goalModal.linkedAccountId ? (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={goalModal.autoSyncBalance}
                onChange={(e) => {
                  const checked = e.target.checked;
                  const linkedAcc = accountsById[goalModal.linkedAccountId];
                  setGoalModal({
                    ...goalModal,
                    autoSyncBalance: checked,
                    currentAmount:
                      checked && linkedAcc
                        ? String(Math.max(0, round2(linkedAcc.totalValueCad)))
                        : goalModal.currentAmount,
                  });
                }}
              />
              <span>
                Auto-sync Current Amount with linked account balance
                {accountsById[goalModal.linkedAccountId]
                  ? ` ($${Math.max(0, round2(accountsById[goalModal.linkedAccountId]!.totalValueCad)).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} CAD)`
                  : ''}
              </span>
            </label>
          ) : null}

          <div className="grid-3">
            <div className="field">
              <label htmlFor="goal-current" className="field-label">
                Current Amount (CAD)
              </label>
              <div className="input-group">
                <span className="input-group-addon">$</span>
                <input
                  id="goal-current"
                  type="number"
                  step="0.01"
                  min="0"
                  className="input tabular-nums"
                  value={goalModal.currentAmount}
                  disabled={Boolean(goalModal.linkedAccountId && goalModal.autoSyncBalance)}
                  onChange={(e) =>
                    setGoalModal({ ...goalModal, currentAmount: e.target.value })
                  }
                  required
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="goal-target" className="field-label">
                Target Amount (CAD)
              </label>
              <div className="input-group">
                <span className="input-group-addon">$</span>
                <input
                  id="goal-target"
                  type="number"
                  step="0.01"
                  min="1"
                  className="input tabular-nums"
                  value={goalModal.targetAmount}
                  onChange={(e) =>
                    setGoalModal({ ...goalModal, targetAmount: e.target.value })
                  }
                  required
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="goal-monthly" className="field-label">
                Monthly Contribution
              </label>
              <div className="input-group">
                <span className="input-group-addon">$</span>
                <input
                  id="goal-monthly"
                  type="number"
                  step="0.01"
                  min="0"
                  className="input tabular-nums"
                  value={goalModal.monthlyContribution}
                  onChange={(e) =>
                    setGoalModal({ ...goalModal, monthlyContribution: e.target.value })
                  }
                  required
                />
              </div>
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="goal-date" className="field-label">
                Target Date (optional)
              </label>
              <input
                id="goal-date"
                type="date"
                className="input tabular-nums"
                value={goalModal.targetDate}
                onChange={(e) => setGoalModal({ ...goalModal, targetDate: e.target.value })}
              />
            </div>

            <div className="field">
              <label htmlFor="goal-priority" className="field-label">
                Priority Order
              </label>
              <input
                id="goal-priority"
                type="number"
                min="1"
                max="100"
                className="input tabular-nums"
                value={goalModal.priority}
                onChange={(e) => setGoalModal({ ...goalModal, priority: e.target.value })}
              />
            </div>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="Confirm Deletion"
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setDeleteTarget(null)}
              disabled={deleting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleConfirmDelete()}
              disabled={deleting}
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </button>
          </>
        }
      >
        {deleteTarget ? (
          <p className="text-secondary">
            Remove <strong>{deleteTarget.name}</strong> from your{' '}
            {workspace === 'demo' ? 'Demo' : 'Live'} budget workspace? This action cannot be undone.
          </p>
        ) : null}
      </Modal>
      {/* Move Money Modal */}
      <MoveMoneyModal
        open={moveMoneyModal.open}
        month={month}
        readyToAssignCad={overview?.readyToAssignCad ?? round2((overview?.monthlyNetIncomeCad ?? 0) - totalBudgeted)}
        categories={overview?.categories ?? []}
        initialFromId={moveMoneyModal.fromId}
        initialToId={moveMoneyModal.toId}
        initialAmount={moveMoneyModal.amount}
        onClose={() => setMoveMoneyModal((prev) => ({ ...prev, open: false }))}
        onError={(msg) => notify(msg, 'error')}
        onSuccess={async (msg) => {
          notify(msg, 'success');
          await loadBudgetData(month);
          bumpRefresh();
        }}
      />
    </div>
  );
}

export default BudgetPage;
