import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeftRight,
  ArrowUpRight,
  Copy,
  Download,
  Keyboard,
  ListChecks,
  Pencil,
  PieChart,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Split,
  Tag,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AuditTagSummary,
  CreateBudgetCategoryRequest,
  CreateRuleRequest,
  CreateTransactionRequest,
  DashboardAccountSummary,
  DuplicatePair,
  ReviewQueueItem,
  SavedTransactionView,
  SplitTransactionLine,
  UpdateTransactionRequest,
} from '@shared/types/api';
import type {
  BudgetCategory,
  CategorizationRule,
  Currency,
  Transaction,
  TransactionAuditTag,
  TransactionBucket,
} from '@shared/types/finance';
import { ApiError, api } from '../api/client';
import {
  AUDIT_TOOLTIP_ITEMS,
  BUCKET_TOOLTIP_ITEMS,
  DateRangePopover,
  EmptyState,
  InfoTooltip,
  KpiCard,
  Modal,
  MoneyText,
  RecommendationsBox,
  SearchableSelect,
  type SearchableSelectOptionMeta,
  SegmentedControl,
  StatusBadge,
  TRANSFER_TOOLTIP_ITEMS,
  type StatusTone,
  PageBackButton,
} from '../components/ui';
import {
  DuplicatesList,
  ReviewCardBody,
  RulePromptBar,
  ShortcutSheet,
  ViewsMenu,
  defaultReviewSelection,
  txDisplayName,
  txOriginalText,
  type ReviewSelection,
  type RulePromptState,
} from '../components/TransactionReview';
import { useApp } from '../context/AppContext';
import { formatDate, formatNumber, getBucketLabel } from '../utils/format';
import {
  buildAccountsHref,
  buildBankingHref,
  buildBudgetHref,
  buildInvestmentsHref,
  buildPlannerHref,
  buildSettingsHref,
  buildTransactionHref,
  getMonthRangeForDate,
} from '../utils/navigation';
import { buildTransactionRecommendations } from '../utils/recommendations';
import './TransactionsPage.css';

type BucketFilter = 'all' | TransactionBucket;
type AuditFilter = 'all' | TransactionAuditTag | 'untagged';
type DirectionFilter = '' | 'inflow' | 'outflow';
type ReviewStateFilter = '' | 'pending' | 'done';

const BUILT_IN_VIEWS: SavedTransactionView[] = [
  {
    id: 'builtin-needs-review',
    name: 'Needs review',
    builtIn: true,
    filters: { reviewState: 'pending', from: '', to: '', includeTransfers: true },
  },
];

function viewStr(v: string | boolean | undefined): string {
  return typeof v === 'string' ? v : '';
}

function normalizeViewFilters(f: SavedTransactionView['filters']): Record<string, string | boolean> {
  return {
    from: viewStr(f.from),
    to: viewStr(f.to),
    accountId: viewStr(f.accountId),
    category: viewStr(f.category),
    categories: viewStr(f.categories),
    bucket: viewStr(f.bucket),
    auditTag: viewStr(f.auditTag),
    direction: viewStr(f.direction),
    search: viewStr(f.search).trim(),
    includeTransfers: f.includeTransfers !== false,
    reviewState: viewStr(f.reviewState),
    pendingOnly: f.pendingOnly === true,
    recurringOnly: f.recurringOnly === true,
  };
}

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

const EMPTY_AUDIT_SUMMARY: AuditTagSummary = {
  removeCad: 0,
  removeCount: 0,
  reviewCad: 0,
  reviewCount: 0,
  okayCad: 0,
  okayCount: 0,
};

function isValidAuditFilterParam(val: string | null): val is AuditFilter {
  return val === 'remove' || val === 'review' || val === 'okay' || val === 'untagged';
}

function isValidDirectionParam(val: string | null): val is Exclude<DirectionFilter, ''> {
  return val === 'inflow' || val === 'outflow';
}

function isTruthyFlag(val: string | null): boolean {
  return val === '1' || val === 'true';
}

function parseCategoriesParam(raw: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function getAuditTagLabel(tag: TransactionAuditTag | null | undefined): string {
  switch (tag) {
    case 'remove':
      return 'Remove';
    case 'review':
      return 'Review';
    case 'okay':
      return 'Okay';
    default:
      return 'Audit';
  }
}

function getAuditTagClass(tag: TransactionAuditTag | null | undefined): string {
  switch (tag) {
    case 'remove':
      return 'is-remove';
    case 'review':
      return 'is-review';
    case 'okay':
      return 'is-okay';
    default:
      return '';
  }
}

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

const SYSTEM_DEFAULT_CATEGORIES: Array<{ name: string; bucket: TransactionBucket }> = [
  { name: 'Payroll', bucket: 'income' },
  { name: 'Income', bucket: 'income' },
  { name: 'Investment Transfer', bucket: 'transfer' },
  { name: 'Credit Card Payment', bucket: 'transfer' },
  { name: 'Transfer', bucket: 'transfer' },
  { name: 'Uncategorized', bucket: 'wants' },
];

const FALLBACK_CATEGORIES: Array<{ name: string; bucket: TransactionBucket }> = [
  { name: 'Housing & Rent', bucket: 'needs' },
  { name: 'Groceries', bucket: 'needs' },
  { name: 'Utilities', bucket: 'needs' },
  { name: 'Transit', bucket: 'needs' },
  { name: 'Healthcare', bucket: 'needs' },
  { name: 'Debt Payment', bucket: 'needs' },
  { name: 'Dining & Coffee', bucket: 'wants' },
  { name: 'Entertainment', bucket: 'wants' },
  { name: 'Subscriptions', bucket: 'wants' },
  { name: 'Shopping', bucket: 'wants' },
  { name: 'Savings & Investing', bucket: 'savings' },
  ...SYSTEM_DEFAULT_CATEGORIES,
];

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getCurrentMonthRange(): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const ym = `${y}-${String(m).padStart(2, '0')}`;
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(daysInMonth).padStart(2, '0')}`,
  };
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

function isValidBucketParam(val: string | null): val is TransactionBucket {
  return (
    val === 'needs' ||
    val === 'wants' ||
    val === 'savings' ||
    val === 'income' ||
    val === 'transfer'
  );
}

function getAccountDestinationHref(
  account: DashboardAccountSummary | undefined,
  accountId: string,
): string {
  if (account?.accountClass === 'banking' || account?.accountClass === 'credit') {
    return buildBankingHref({ accountId });
  }
  if (account?.accountClass === 'investment') {
    return buildInvestmentsHref({ accountId });
  }
  return buildAccountsHref({ tab: 'accounts', accountId });
}

interface ParsedTransactionsUrl {
  search: string;
  accountId: string;
  category: string;
  categories: string[];
  bucket: BucketFilter;
  auditTag: AuditFilter;
  direction: DirectionFilter;
  includeTransfers: boolean;
  reviewState: ReviewStateFilter;
  pendingOnly: boolean;
  recurringOnly: boolean;
  importBatchId: string;
  txId: string;
  from: string;
  to: string;
  view: string;
  reviewOpen: boolean;
  duplicatesOpen: boolean;
  rulesOpen: boolean;
  rulePattern: string;
  categoriesModalOpen: boolean;
  addModalOpen: boolean;
}

function parseTransactionsSearchParams(
  sp: URLSearchParams,
  defaultMonthRange: { from: string; to: string },
): ParsedTransactionsUrl {
  const search = sp.get('search') ?? sp.get('merchant') ?? '';
  const accountId = (sp.get('accountId') ?? '').trim();
  const rawCategory = (sp.get('category') ?? '').trim();
  const parsedCategories = parseCategoriesParam(sp.get('categories'));
  const categories = parsedCategories.length > 1 ? parsedCategories : [];
  const category = rawCategory || (parsedCategories.length === 1 ? parsedCategories[0] : '');

  const bucketRaw = sp.get('bucket');
  const bucket: BucketFilter = isValidBucketParam(bucketRaw) ? bucketRaw : 'all';

  const auditRaw = sp.get('auditTag');
  const auditTag: AuditFilter = isValidAuditFilterParam(auditRaw) ? auditRaw : 'all';

  const dirRaw = sp.get('direction') ?? sp.get('type');
  const direction: DirectionFilter = isValidDirectionParam(dirRaw) ? dirRaw : '';

  const incTransRaw = sp.get('includeTransfers');
  const includeTransfers = !(incTransRaw === '0' || incTransRaw === 'false');

  const reviewStateRaw = sp.get('reviewState');
  const reviewState: ReviewStateFilter =
    reviewStateRaw === 'pending' || reviewStateRaw === 'done'
      ? reviewStateRaw
      : isTruthyFlag(sp.get('reviewOnly'))
        ? 'pending'
        : '';

  const pendingOnly = isTruthyFlag(sp.get('pending')) || isTruthyFlag(sp.get('pendingOnly'));
  const recurringOnly =
    isTruthyFlag(sp.get('recurring')) || isTruthyFlag(sp.get('recurringOnly'));
  const importBatchId = (sp.get('importBatchId') ?? '').trim();
  const txId = (sp.get('txId') ?? '').trim();
  const view = (sp.get('view') ?? '').trim();

  const hasExplicitRange =
    sp.has('from') || sp.has('to') || sp.has('startDate') || sp.has('endDate');
  const monthParam = (sp.get('month') ?? '').trim();
  const monthRange = monthParam ? getMonthRangeForDate(monthParam) : null;
  const hasEntityDeepLink = Boolean(
    accountId ||
      txId ||
      search.trim() ||
      importBatchId ||
      reviewState === 'pending' ||
      pendingOnly ||
      recurringOnly,
  );

  let from: string;
  let to: string;
  if (hasExplicitRange) {
    from = (sp.get('from') ?? sp.get('startDate') ?? '').trim();
    to = (sp.get('to') ?? sp.get('endDate') ?? '').trim();
  } else if (monthRange) {
    from = monthRange.from;
    to = monthRange.to;
  } else if (hasEntityDeepLink) {
    from = '';
    to = '';
  } else {
    from = defaultMonthRange.from;
    to = defaultMonthRange.to;
  }

  return {
    search,
    accountId,
    category,
    categories,
    bucket,
    auditTag,
    direction,
    includeTransfers,
    reviewState,
    pendingOnly,
    recurringOnly,
    importBatchId,
    txId,
    from,
    to,
    view,
    reviewOpen: isTruthyFlag(sp.get('review')),
    duplicatesOpen: isTruthyFlag(sp.get('duplicates')),
    rulesOpen: isTruthyFlag(sp.get('rules')),
    rulePattern: (sp.get('rulePattern') ?? '').trim(),
    categoriesModalOpen: isTruthyFlag(sp.get('categoriesModal')),
    addModalOpen: isTruthyFlag(sp.get('add')),
  };
}

interface TxFormState {
  open: boolean;
  editingId: string | null;
  accountId: string;
  date: string;
  direction: 'expense' | 'income';
  amountAbs: string;
  currency: Currency;
  merchant: string;
  description: string;
  category: string;
  bucket: TransactionBucket;
  auditTag: TransactionAuditTag | null;
  isTransfer: boolean;
  isRecurring: boolean;
  pending: boolean;
  notes: string;
}

interface RuleFormState {
  pattern: string;
  matchType: CategorizationRule['matchType'];
  category: string;
  bucket: TransactionBucket;
  merchantOverride: string;
  isTransfer: boolean;
  priority: string;
}

export function TransactionsPage() {
  const { workspace, refreshKey, notify, bumpRefresh, budgetSplit } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const defaultMonthRange = useMemo(() => getCurrentMonthRange(), []);
  const initialUrlState = useMemo(
    () => parseTransactionsSearchParams(searchParams, defaultMonthRange),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Filters
  const [searchInput, setSearchInput] = useState<string>(initialUrlState.search);
  const [debouncedSearch, setDebouncedSearch] = useState<string>(initialUrlState.search.trim());
  const [accountFilter, setAccountFilter] = useState<string>(initialUrlState.accountId);
  const [categoryFilter, setCategoryFilter] = useState<string>(initialUrlState.category);
  const [categoriesFilter, setCategoriesFilter] = useState<string[]>(initialUrlState.categories);
  const [bucketFilter, setBucketFilter] = useState<BucketFilter>(initialUrlState.bucket);
  const [auditFilter, setAuditFilter] = useState<AuditFilter>(initialUrlState.auditTag);
  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>(initialUrlState.direction);
  const [fromDate, setFromDate] = useState<string>(initialUrlState.from);
  const [toDate, setToDate] = useState<string>(initialUrlState.to);
  const [includeTransfers, setIncludeTransfers] = useState<boolean>(
    initialUrlState.includeTransfers,
  );
  const [reviewStateFilter, setReviewStateFilter] = useState<ReviewStateFilter>(
    initialUrlState.reviewState,
  );
  const [pendingOnly, setPendingOnly] = useState<boolean>(initialUrlState.pendingOnly);
  const [recurringOnly, setRecurringOnly] = useState<boolean>(initialUrlState.recurringOnly);
  const [importBatchIdFilter, setImportBatchIdFilter] = useState<string>(
    initialUrlState.importBatchId,
  );
  const [targetTxId, setTargetTxId] = useState<string>(initialUrlState.txId);
  const [highlightedTxId, setHighlightedTxId] = useState<string | null>(
    () => initialUrlState.txId || null,
  );
  const scrolledTxIdRef = useRef<string | null>(null);

  // Endless scroll
  const PAGE_SIZE = 50;
  const [loadingMore, setLoadingMore] = useState<boolean>(false);

  // Data state
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [totalInflowCad, setTotalInflowCad] = useState<number>(0);
  const [totalOutflowCad, setTotalOutflowCad] = useState<number>(0);
  const [auditSummary, setAuditSummary] = useState<AuditTagSummary>(EMPTY_AUDIT_SUMMARY);
  const [accounts, setAccounts] = useState<DashboardAccountSummary[]>([]);
  const [budgetCategories, setBudgetCategories] = useState<BudgetCategory[]>([]);
  const [rules, setRules] = useState<CategorizationRule[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Selection & Bulk Categorize / Audit
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCategory, setBulkCategory] = useState<string>('Groceries');
  const [bulkBucket, setBulkBucket] = useState<TransactionBucket>('needs');
  const [bulkIsTransfer, setBulkIsTransfer] = useState<boolean>(false);
  const [bulkAuditTag, setBulkAuditTag] = useState<TransactionAuditTag | ''>('remove');
  const [savingBulk, setSavingBulk] = useState<boolean>(false);

  // Inline row update state & Paired transfer popover
  const [updatingRowIds, setUpdatingRowIds] = useState<Set<string>>(new Set());
  const [pairMenu, setPairMenu] = useState<{
    tx: Transaction;
    top: number;
    left: number;
  } | null>(null);
  const [pairMenuClosing, setPairMenuClosing] = useState<boolean>(false);
  const pairMenuCloseTimerRef = useRef<number | null>(null);
  const pairMenuRef = useRef<HTMLDivElement | null>(null);
  const [importBatchFlash, setImportBatchFlash] = useState<boolean>(false);
  const lastFlashedBatchKeyRef = useRef<string | null>(null);

  // Needs review queue
  const [reviewItems, setReviewItems] = useState<ReviewQueueItem[]>([]);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [reviewOpen, setReviewOpen] = useState<boolean>(initialUrlState.reviewOpen);
  const [reviewSelection, setReviewSelection] = useState<ReviewSelection>({
    txId: null,
    chip: null,
    manual: null,
  });
  const [reviewBusy, setReviewBusy] = useState<boolean>(false);
  const reviewSeqRef = useRef(0);

  // Always-do-this rule prompt
  const [rulePrompt, setRulePrompt] = useState<RulePromptState | null>(null);
  const [rulePromptBusy, setRulePromptBusy] = useState<boolean>(false);
  const nudgedRef = useRef<Set<string>>(new Set());
  const ruleSeqRef = useRef(0);

  // Duplicates
  const [dupPairs, setDupPairs] = useState<DuplicatePair[]>([]);
  const [dupsOpen, setDupsOpen] = useState<boolean>(initialUrlState.duplicatesOpen);
  const [dupBusyId, setDupBusyId] = useState<string | null>(null);
  const dupSeqRef = useRef(0);

  // Saved views
  const [savedViews, setSavedViews] = useState<SavedTransactionView[]>([]);
  const [viewsLoaded, setViewsLoaded] = useState<boolean>(false);
  const viewsSeqRef = useRef(0);

  // Keyboard shortcuts
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [focusedTxId, setFocusedTxId] = useState<string | null>(null);
  const listRef = useRef<HTMLElement | null>(null);

  // Add / Edit Transaction Modal
  const [txModal, setTxModal] = useState<TxFormState>(() => ({
    open: initialUrlState.addModalOpen,
    editingId: null,
    accountId: initialUrlState.accountId,
    date: workspace === 'demo' ? '2026-12-11' : getTodayIso(),
    direction: 'expense',
    amountAbs: '',
    currency: 'CAD',
    merchant: '',
    description: '',
    category: 'Groceries',
    bucket: 'needs',
    auditTag: null,
    isTransfer: false,
    isRecurring: false,
    pending: false,
    notes: '',
  }));
  const [savingTx, setSavingTx] = useState<boolean>(false);
  const txModalEditingIdRef = useRef<string | null>(null);
  txModalEditingIdRef.current = txModal.editingId;

  // Delete Transaction Modal
  const [deleteTxTarget, setDeleteTxTarget] = useState<Transaction | null>(null);
  const [deletingTx, setDeletingTx] = useState<boolean>(false);

  // Split Transaction Modal
  const [splitTxTarget, setSplitTxTarget] = useState<Transaction | null>(null);
  const [splitLines, setSplitLines] = useState<
    Array<{ amount: string; category: string; bucket: TransactionBucket; notes: string }>
  >([]);
  const [savingSplit, setSavingSplit] = useState<boolean>(false);

  // Undo stack for transaction edits, creations, deletions, and bulk updates
  type UndoEntry =
    | {
        kind: 'update_many';
        label: string;
        snapshots: Array<{ id: string; patch: UpdateTransactionRequest }>;
      }
    | {
        kind: 'delete_created';
        label: string;
        id: string;
      }
    | {
        kind: 'recreate_deleted';
        label: string;
        payload: CreateTransactionRequest;
      };

  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [undoing, setUndoing] = useState<boolean>(false);

  const pushUndo = useCallback((entry: UndoEntry) => {
    setUndoStack((prev) => [...prev.slice(-24), entry]);
  }, []);

  // Auto-Categorization Rules Slide-over Panel
  const [rulesOpen, setRulesOpen] = useState<boolean>(initialUrlState.rulesOpen);
  const [ruleForm, setRuleForm] = useState<RuleFormState>(() => ({
    pattern: initialUrlState.rulePattern,
    matchType: 'contains',
    category: 'Groceries',
    bucket: 'needs',
    merchantOverride: '',
    isTransfer: false,
    priority: '25',
  }));
  const [savingRule, setSavingRule] = useState<boolean>(false);
  const [applyingRules, setApplyingRules] = useState<boolean>(false);
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null);
  const [togglingRuleId, setTogglingRuleId] = useState<string | null>(null);

  // Per-profile Categories Manager Modal
  const [categoriesOpen, setCategoriesOpen] = useState<boolean>(initialUrlState.categoriesModalOpen);
  const [catFilter, setCatFilter] = useState<BucketFilter>('all');
  const [catEditingId, setCatEditingId] = useState<string | null>(null);
  const [catName, setCatName] = useState<string>('');
  const [catBucket, setCatBucket] = useState<TransactionBucket>('wants');
  const [catMonthlyLimit, setCatMonthlyLimit] = useState<string>('0');
  const [catColor, setCatColor] = useState<string>(CATEGORY_SWATCHES[0]);
  const [savingCategory, setSavingCategory] = useState<boolean>(false);
  const [deletingCategoryId, setDeletingCategoryId] = useState<string | null>(null);

  const selectAllCheckboxRef = useRef<HTMLInputElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const prevWorkspaceRef = useRef(workspace);
  const txFetchSeqRef = useRef(0);
  const loadedCountRef = useRef(0);
  loadedCountRef.current = transactions.length;

  const searchKey = searchParams.toString();
  const lastWrittenSearchRef = useRef<string | null>(null);
  const skipNextUrlWriteRef = useRef<boolean>(false);
  const pendingUrlViewRef = useRef<string | null>(initialUrlState.view || null);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 240);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Reset selection & transient per-workspace state only when workspace actually changes
  useEffect(() => {
    if (prevWorkspaceRef.current !== workspace) {
      prevWorkspaceRef.current = workspace;
      nudgedRef.current = new Set();
      setUndoStack([]);
      setRulePrompt(null);
      setReviewItems([]);
      setReviewOpen(false);
      setAccountFilter('');
      setTargetTxId('');
      setImportBatchIdFilter('');
      setHighlightedTxId(null);
      setFocusedTxId(null);
      setPairMenu(null);
      setSelectedIds(new Set());
    }
  }, [workspace]);

  // Reset selection when filters change
  useEffect(() => {
    setSelectedIds(new Set());
  }, [
    debouncedSearch,
    accountFilter,
    categoryFilter,
    categoriesFilter,
    bucketFilter,
    auditFilter,
    directionFilter,
    fromDate,
    toDate,
    includeTransfers,
    reviewStateFilter,
    pendingOnly,
    recurringOnly,
    importBatchIdFilter,
  ]);

  const refSeqRef = useRef(0);
  const loadReferenceData = useCallback(async () => {
    const seq = ++refSeqRef.current;
    try {
      const [accRes, budgetRes, rulesRes] = await Promise.all([
        api.accounts.list(),
        api.budget.overview(),
        api.transactions.listRules(),
      ]);
      if (seq !== refSeqRef.current) return;
      setAccounts(accRes.accounts);
      setBudgetCategories(budgetRes.categories);
      setRules(rulesRes.rules);
    } catch {
      // Reference errors surface via ledger fetch or actions
    }
  }, []);

  const loadReview = useCallback(async () => {
    const seq = ++reviewSeqRef.current;
    try {
      const res = await api.transactions.reviewQueue(50);
      if (seq !== reviewSeqRef.current) return;
      setReviewItems((prev) => {
        const incoming = new Map(res.items.map((i) => [i.transaction.id, i]));
        const kept = prev
          .filter((i) => incoming.has(i.transaction.id))
          .map((i) => incoming.get(i.transaction.id) as ReviewQueueItem);
        const keptIds = new Set(kept.map((i) => i.transaction.id));
        return [...kept, ...res.items.filter((i) => !keptIds.has(i.transaction.id))];
      });
      setPendingCount(res.pendingCount);
    } catch {
      // Review queue is supplementary; ledger errors surface elsewhere
    }
  }, []);

  const loadDuplicates = useCallback(async () => {
    const seq = ++dupSeqRef.current;
    try {
      const res = await api.transactions.duplicates();
      if (seq !== dupSeqRef.current) return;
      setDupPairs(res.pairs);
    } catch {
      // supplementary
    }
  }, []);

  const loadViews = useCallback(async () => {
    const seq = ++viewsSeqRef.current;
    try {
      const res = await api.transactions.getViews();
      if (seq !== viewsSeqRef.current) return;
      setSavedViews(res.views.filter((v) => !v.builtIn));
    } catch {
      // supplementary
    } finally {
      if (seq === viewsSeqRef.current) {
        setViewsLoaded(true);
      }
    }
  }, []);

  const loadTransactions = useCallback(
    async (showSpinner = false, preserveLoadedCount = true) => {
      const seq = ++txFetchSeqRef.current;
      if (showSpinner) setLoading(true);
      setError(null);
      const fetchLimit = preserveLoadedCount
        ? Math.min(500, Math.max(PAGE_SIZE, loadedCountRef.current))
        : PAGE_SIZE;
      try {
        const res = await api.transactions.list({
          search: debouncedSearch || undefined,
          accountId: accountFilter || undefined,
          category: categoriesFilter.length === 0 ? categoryFilter || undefined : undefined,
          categories: categoriesFilter.length > 0 ? categoriesFilter : undefined,
          bucket: bucketFilter === 'all' ? undefined : bucketFilter,
          auditTag: auditFilter === 'all' ? undefined : auditFilter,
          direction: directionFilter || undefined,
          pendingOnly: pendingOnly ? true : undefined,
          recurringOnly: recurringOnly ? true : undefined,
          importBatchId: importBatchIdFilter || undefined,
          txId: targetTxId || undefined,
          includeTransfers,
          ...(reviewStateFilter ? { reviewState: reviewStateFilter } : {}),
          from: fromDate || undefined,
          to: toDate || undefined,
          limit: fetchLimit,
          offset: 0,
        });
        if (seq !== txFetchSeqRef.current) return;
        setTransactions(res.transactions);
        setTotalCount(res.totalCount);
        setTotalInflowCad(res.totalInflowCad);
        setTotalOutflowCad(res.totalOutflowCad);
        setAuditSummary(res.auditSummary ?? EMPTY_AUDIT_SUMMARY);
        void loadReview();
        void loadDuplicates();
      } catch (err) {
        if (seq !== txFetchSeqRef.current) return;
        setError(err instanceof ApiError ? err.message : 'Unable to load transactions');
      } finally {
        if (seq === txFetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [
      accountFilter,
      auditFilter,
      bucketFilter,
      categoriesFilter,
      categoryFilter,
      debouncedSearch,
      directionFilter,
      fromDate,
      importBatchIdFilter,
      includeTransfers,
      loadDuplicates,
      loadReview,
      pendingOnly,
      recurringOnly,
      reviewStateFilter,
      targetTxId,
      toDate,
    ],
  );

  const loadMoreTransactions = useCallback(async () => {
    if (loading || loadingMore || transactions.length >= totalCount) return;
    const seq = txFetchSeqRef.current;
    setLoadingMore(true);
    try {
      const res = await api.transactions.list({
        search: debouncedSearch || undefined,
        accountId: accountFilter || undefined,
        category: categoriesFilter.length === 0 ? categoryFilter || undefined : undefined,
        categories: categoriesFilter.length > 0 ? categoriesFilter : undefined,
        bucket: bucketFilter === 'all' ? undefined : bucketFilter,
        auditTag: auditFilter === 'all' ? undefined : auditFilter,
        direction: directionFilter || undefined,
        pendingOnly: pendingOnly ? true : undefined,
        recurringOnly: recurringOnly ? true : undefined,
        importBatchId: importBatchIdFilter || undefined,
        includeTransfers,
        ...(reviewStateFilter ? { reviewState: reviewStateFilter } : {}),
        from: fromDate || undefined,
        to: toDate || undefined,
        limit: PAGE_SIZE,
        offset: transactions.length,
      });
      if (seq !== txFetchSeqRef.current) return;
      setTransactions((prev) => {
        const seen = new Set(prev.map((t) => t.id));
        const next = res.transactions.filter((t) => !seen.has(t.id));
        return [...prev, ...next];
      });
      setTotalCount(res.totalCount);
      setTotalInflowCad(res.totalInflowCad);
      setTotalOutflowCad(res.totalOutflowCad);
      setAuditSummary(res.auditSummary ?? EMPTY_AUDIT_SUMMARY);
    } catch (err) {
      if (seq !== txFetchSeqRef.current) return;
      setError(err instanceof ApiError ? err.message : 'Unable to load more transactions');
    } finally {
      if (seq === txFetchSeqRef.current) {
        setLoadingMore(false);
      }
    }
  }, [
    accountFilter,
    auditFilter,
    bucketFilter,
    categoriesFilter,
    categoryFilter,
    debouncedSearch,
    directionFilter,
    fromDate,
    importBatchIdFilter,
    includeTransfers,
    loading,
    loadingMore,
    pendingOnly,
    recurringOnly,
    reviewStateFilter,
    toDate,
    totalCount,
    transactions.length,
  ]);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData, refreshKey, workspace]);

  useEffect(() => {
    void loadReview();
    void loadDuplicates();
    void loadViews();
  }, [loadReview, loadDuplicates, loadViews, refreshKey, workspace]);

  useEffect(() => {
    void loadTransactions(transactions.length === 0 && loading, false);
  }, [loadTransactions, refreshKey, workspace]); // eslint-disable-line react-hooks/exhaustive-deps

  // Endless scroll observer
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMoreTransactions();
        }
      },
      { rootMargin: '240px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMoreTransactions]);

  // Sync deep-linked txId when URL changes
  useEffect(() => {
    if (targetTxId) {
      setHighlightedTxId(targetTxId);
      setFocusedTxId(targetTxId);
      scrolledTxIdRef.current = null;
    }
  }, [targetTxId]);

  const jumpToTransactionRow = useCallback((txId: string) => {
    setHighlightedTxId(txId);
    setFocusedTxId(txId);
    scrolledTxIdRef.current = null;
  }, []);

  // Scroll to and highlight deep-linked transaction (desktop table or mobile card list)
  useEffect(() => {
    if (!highlightedTxId || loading) return;
    const found = transactions.some((tx) => tx.id === highlightedTxId);
    if (!found) {
      if (!loadingMore && transactions.length < totalCount) {
        void loadMoreTransactions();
      }
      return;
    }
    if (scrolledTxIdRef.current === highlightedTxId) return;
    scrolledTxIdRef.current = highlightedTxId;

    const rafId = window.requestAnimationFrame(() => {
      const candidates = document.querySelectorAll<HTMLElement>('[data-tx-id]');
      for (const el of candidates) {
        if (el.dataset.txId === highlightedTxId && el.offsetParent !== null) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          break;
        }
      }
    });

    const clearTimer = window.setTimeout(() => {
      setHighlightedTxId((current) => (current === highlightedTxId ? null : current));
    }, 4500);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(clearTimer);
    };
  }, [highlightedTxId, loading, loadingMore, loadMoreTransactions, totalCount, transactions]);

  // Close rules slide-over on Escape and lock body scroll
  useEffect(() => {
    if (!rulesOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRulesOpen(false);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [rulesOpen]);

  const closePairMenu = useCallback(() => {
    if (pairMenuCloseTimerRef.current !== null) {
      window.clearTimeout(pairMenuCloseTimerRef.current);
      pairMenuCloseTimerRef.current = null;
    }
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      setPairMenuClosing(false);
      setPairMenu(null);
      return;
    }
    setPairMenuClosing(true);
    pairMenuCloseTimerRef.current = window.setTimeout(() => {
      pairMenuCloseTimerRef.current = null;
      setPairMenuClosing(false);
      setPairMenu(null);
    }, 115);
  }, []);

  const openPairMenu = useCallback((next: { tx: Transaction; top: number; left: number }) => {
    if (pairMenuCloseTimerRef.current !== null) {
      window.clearTimeout(pairMenuCloseTimerRef.current);
      pairMenuCloseTimerRef.current = null;
    }
    setPairMenuClosing(false);
    setPairMenu(next);
  }, []);

  useEffect(() => {
    return () => {
      if (pairMenuCloseTimerRef.current !== null) {
        window.clearTimeout(pairMenuCloseTimerRef.current);
      }
    };
  }, []);

  // Flash all rows belonging to a deep-linked import batch when it finishes loading
  useEffect(() => {
    if (!importBatchIdFilter) {
      setImportBatchFlash(false);
      lastFlashedBatchKeyRef.current = null;
      return;
    }
    if (loading || transactions.length === 0) return;
    const hasBatchRow = transactions.some((tx) => tx.importBatchId === importBatchIdFilter);
    if (!hasBatchRow) return;
    const key = `${importBatchIdFilter}|${transactions.length}`;
    if (lastFlashedBatchKeyRef.current === key) return;
    lastFlashedBatchKeyRef.current = key;
    setImportBatchFlash(true);
    const timer = window.setTimeout(() => {
      setImportBatchFlash(false);
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [importBatchIdFilter, loading, transactions]);

  // Close Paired transfer popover on Escape, outside click, or scroll
  useEffect(() => {
    if (!pairMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (pairMenuRef.current && !pairMenuRef.current.contains(e.target as Node)) {
        closePairMenu();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closePairMenu();
      }
    };
    const onScroll = () => closePairMenu();
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [pairMenu, closePairMenu]);

  const accountsById = useMemo(() => {
    const map: Record<string, DashboardAccountSummary> = {};
    for (const acc of accounts) {
      map[acc.id] = acc;
    }
    return map;
  }, [accounts]);

  // Hydrate default account when Add modal is opened via ?add=1 before accounts finish loading
  useEffect(() => {
    if (!txModal.open || txModal.editingId || txModal.accountId || accounts.length === 0) return;
    const defaultAcc =
      (accountFilter ? accountsById[accountFilter] : undefined) ??
      accounts.find((a) => !a.isHidden) ??
      accounts[0];
    if (defaultAcc) {
      setTxModal((prev) => ({
        ...prev,
        accountId: defaultAcc.id,
        currency: defaultAcc.currency,
      }));
    }
  }, [txModal.open, txModal.editingId, txModal.accountId, accounts, accountFilter, accountsById]);

  const visibleAccounts = useMemo(
    () => accounts.filter((acc) => !acc.isHidden),
    [accounts],
  );

  const categoryBucketMap = useMemo(() => {
    const map = new Map<string, TransactionBucket>();
    for (const f of FALLBACK_CATEGORIES) {
      map.set(f.name.toLowerCase(), f.bucket);
    }
    for (const c of budgetCategories) {
      map.set(c.name.toLowerCase(), c.bucket);
    }
    return map;
  }, [budgetCategories]);

  const { knownCategories, categoryOptionMeta } = useMemo(() => {
    const meta: Record<string, SearchableSelectOptionMeta> = {};
    const allNames = new Set<string>();

    if (budgetCategories.length > 0) {
      for (const c of budgetCategories) allNames.add(c.name);
      for (const s of SYSTEM_DEFAULT_CATEGORIES) allNames.add(s.name);
    } else {
      for (const f of FALLBACK_CATEGORIES) allNames.add(f.name);
    }
    for (const tx of transactions) {
      if (tx.category) allNames.add(tx.category);
    }
    for (const r of rules) {
      if (r.category) allNames.add(r.category);
    }

    const byId = new Map(budgetCategories.map((c) => [c.id, c]));
    const childrenByParentId = new Map<string, BudgetCategory[]>();
    const budgetNameSet = new Set(budgetCategories.map((c) => c.name));
    const topLevelNames = new Set<string>();

    for (const cat of budgetCategories) {
      if (cat.parentId && byId.has(cat.parentId)) {
        const list = childrenByParentId.get(cat.parentId) ?? [];
        list.push(cat);
        childrenByParentId.set(cat.parentId, list);
      } else {
        topLevelNames.add(cat.name);
      }
    }

    // Any extra system/transaction/rule category not in budgetCategories goes at top level
    for (const name of allNames) {
      if (!budgetNameSet.has(name)) {
        topLevelNames.add(name);
      }
    }

    const sortedTopLevel = Array.from(topLevelNames).sort((a, b) => a.localeCompare(b));
    const ordered: string[] = [];
    const seen = new Set<string>();

    for (const topName of sortedTopLevel) {
      if (!seen.has(topName)) {
        ordered.push(topName);
        seen.add(topName);
      }
      const parentCat = budgetCategories.find(
        (c) => c.name === topName && (!c.parentId || !byId.has(c.parentId)),
      );
      if (parentCat) {
        const children = (childrenByParentId.get(parentCat.id) ?? []).sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        for (const child of children) {
          if (!seen.has(child.name)) {
            ordered.push(child.name);
            seen.add(child.name);
            meta[child.name] = { isSubcategory: true, parentName: parentCat.name };
          }
        }
      }
    }

    return { knownCategories: ordered, categoryOptionMeta: meta };
  }, [budgetCategories, rules, transactions]);

  const formatCategoryOptionLabel = useCallback(
    (name: string) =>
      categoryOptionMeta[name]?.isSubcategory ? `\u00A0\u00A0\u00A0↳ ${name}` : name,
    [categoryOptionMeta],
  );

  const filteredManagedCategories = useMemo(() => {
    if (catFilter === 'all') return budgetCategories;
    return budgetCategories.filter((c) => c.bucket === catFilter);
  }, [budgetCategories, catFilter]);

  const activeMonth = useMemo(() => {
    if (fromDate && toDate && fromDate.slice(0, 7) === toDate.slice(0, 7)) {
      return fromDate.slice(0, 7);
    }
    if (
      fromDate &&
      toDate &&
      /^\d{4}-01-01$/.test(fromDate) &&
      toDate === `${fromDate.slice(0, 4)}-12-31`
    ) {
      return fromDate.slice(0, 4);
    }
    return (toDate || fromDate || defaultMonthRange.from).slice(0, 7);
  }, [fromDate, toDate, defaultMonthRange.from]);

  const netCashFlowCad = Math.round((totalInflowCad - totalOutflowCad + Number.EPSILON) * 100) / 100;

  const hasActiveFilters =
    Boolean(searchInput.trim()) ||
    Boolean(accountFilter) ||
    Boolean(categoryFilter) ||
    categoriesFilter.length > 0 ||
    bucketFilter !== 'all' ||
    auditFilter !== 'all' ||
    directionFilter !== '' ||
    reviewStateFilter !== '' ||
    pendingOnly ||
    recurringOnly ||
    Boolean(importBatchIdFilter) ||
    Boolean(targetTxId) ||
    fromDate !== defaultMonthRange.from ||
    toDate !== defaultMonthRange.to ||
    !includeTransfers;

  const resetFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setAccountFilter('');
    setCategoryFilter('');
    setCategoriesFilter([]);
    setBucketFilter('all');
    setAuditFilter('all');
    setDirectionFilter('');
    setReviewStateFilter('');
    setPendingOnly(false);
    setRecurringOnly(false);
    setImportBatchIdFilter('');
    setTargetTxId('');
    setHighlightedTxId(null);
    setFromDate(defaultMonthRange.from);
    setToDate(defaultMonthRange.to);
    setIncludeTransfers(true);
  };

  // Selection helpers
  const visibleIds = useMemo(() => transactions.map((tx) => tx.id), [transactions]);
  const selectedOnPageCount = useMemo(
    () => visibleIds.filter((id) => selectedIds.has(id)).length,
    [selectedIds, visibleIds],
  );
  const allOnPageSelected = visibleIds.length > 0 && selectedOnPageCount === visibleIds.length;
  const someOnPageSelected = selectedOnPageCount > 0 && !allOnPageSelected;

  useEffect(() => {
    if (selectAllCheckboxRef.current) {
      selectAllCheckboxRef.current.indeterminate = someOnPageSelected;
    }
  }, [someOnPageSelected]);

  const toggleSelectAllOnPage = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
    });
  };

  const toggleRowSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Inline row update helpers
  const markRowUpdating = (id: string, busy: boolean) => {
    setUpdatingRowIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleInlineCategoryChange = async (tx: Transaction, nextCategory: string) => {
    if (nextCategory === tx.category) return;
    const mappedBucket = categoryBucketMap.get(nextCategory.toLowerCase());
    const nextBucket: TransactionBucket = mappedBucket ?? tx.bucket;
    const nextIsTransfer =
      mappedBucket === 'transfer'
        ? true
        : mappedBucket === 'savings'
          ? tx.isTransfer
          : mappedBucket !== undefined
            ? false
            : tx.isTransfer;

    const undoSnapshot: UpdateTransactionRequest = {
      category: tx.category,
      bucket: tx.bucket,
      isTransfer: tx.isTransfer,
    };

    markRowUpdating(tx.id, true);
    try {
      await api.transactions.update(tx.id, {
        category: nextCategory,
        bucket: nextBucket,
        isTransfer: nextIsTransfer,
      });
      pushUndo({
        kind: 'update_many',
        label: `Change "${tx.merchant || tx.description}" to ${nextCategory}`,
        snapshots: [{ id: tx.id, patch: undoSnapshot }],
      });
      notify(`Updated "${tx.merchant || tx.description}" to ${nextCategory}.`, 'success');
      void offerRule(txDisplayName(tx), nextCategory, nextBucket);
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to update category', 'error');
    } finally {
      markRowUpdating(tx.id, false);
    }
  };

  const handleInlineAuditTagChange = async (
    tx: Transaction,
    nextTag: TransactionAuditTag | null,
  ) => {
    const prevTag = tx.auditTag ?? null;
    if (nextTag === prevTag) return;

    markRowUpdating(tx.id, true);
    try {
      await api.transactions.update(tx.id, { auditTag: nextTag });
      pushUndo({
        kind: 'update_many',
        label: `Audit tag "${tx.merchant || tx.description}" to ${getAuditTagLabel(nextTag)}`,
        snapshots: [{ id: tx.id, patch: { auditTag: prevTag } }],
      });
      notify(
        nextTag
          ? `Tagged "${tx.merchant || tx.description}" as ${getAuditTagLabel(nextTag)}.`
          : `Cleared audit tag on "${tx.merchant || tx.description}".`,
        'success',
      );
      bumpRefresh();
      await loadTransactions(false, true);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to update audit tag', 'error');
    } finally {
      markRowUpdating(tx.id, false);
    }
  };

  const handleBulkAuditTag = async () => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const nextTag: TransactionAuditTag | null = bulkAuditTag === '' ? null : bulkAuditTag;
    const snapshots = transactions
      .filter((t) => selectedIds.has(t.id))
      .map((t) => ({ id: t.id, patch: { auditTag: t.auditTag ?? null } }));

    setSavingBulk(true);
    try {
      const res = await api.transactions.bulkAudit({ ids, auditTag: nextTag });
      if (snapshots.length > 0) {
        pushUndo({
          kind: 'update_many',
          label: `Bulk audit tag ${res.updatedCount} transaction(s)`,
          snapshots,
        });
      }
      notify(
        nextTag
          ? `Tagged ${res.updatedCount} transaction(s) as ${getAuditTagLabel(nextTag)}.`
          : `Cleared audit tag on ${res.updatedCount} transaction(s).`,
        'success',
      );
      setSelectedIds(new Set());
      bumpRefresh();
      await loadTransactions(false, true);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to bulk update audit tags', 'error');
    } finally {
      setSavingBulk(false);
    }
  };

  const handleToggleTransfer = async (tx: Transaction) => {
    const nextIsTransfer = !tx.isTransfer;
    const mapped = categoryBucketMap.get(tx.category.toLowerCase());
    let nextBucket: TransactionBucket;
    if (nextIsTransfer) {
      nextBucket =
        tx.bucket === 'savings' || mapped === 'savings' ? 'savings' : 'transfer';
    } else {
      if (mapped && mapped !== 'transfer') {
        nextBucket = mapped;
      } else {
        nextBucket = tx.amount > 0 ? 'income' : 'wants';
      }
    }

    const undoSnapshot: UpdateTransactionRequest = {
      isTransfer: tx.isTransfer,
      bucket: tx.bucket,
    };

    markRowUpdating(tx.id, true);
    try {
      await api.transactions.update(tx.id, {
        isTransfer: nextIsTransfer,
        bucket: nextBucket,
      });
      pushUndo({
        kind: 'update_many',
        label: `Toggle transfer on "${tx.merchant || tx.description}"`,
        snapshots: [{ id: tx.id, patch: undoSnapshot }],
      });
      notify(
        nextIsTransfer
          ? `Marked "${tx.merchant || tx.description}" as transfer (excluded from spending).`
          : `Unmarked transfer flag on "${tx.merchant || tx.description}".`,
        'info',
      );
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to toggle transfer status', 'error');
    } finally {
      markRowUpdating(tx.id, false);
    }
  };

  // Bulk categorize
  const handleBulkCategorize = async (e: React.FormEvent) => {
    e.preventDefault();
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (!bulkCategory.trim()) {
      notify('Please enter or select a category for bulk update.', 'error');
      return;
    }

    const selectedSet = new Set(ids);
    const bulkMerchants = new Set(
      transactions.filter((t) => selectedSet.has(t.id)).map((t) => txDisplayName(t).toLowerCase()),
    );
    const bulkMerchantName =
      bulkMerchants.size === 1
        ? txDisplayName(transactions.find((t) => selectedSet.has(t.id)) as Transaction)
        : null;
    const bulkSnapshots = transactions
      .filter((t) => selectedSet.has(t.id))
      .map((t) => ({
        id: t.id,
        patch: {
          category: t.category,
          bucket: t.bucket,
          isTransfer: t.isTransfer,
        } satisfies UpdateTransactionRequest,
      }));

    setSavingBulk(true);
    try {
      const res = await api.transactions.bulkCategorize({
        ids,
        category: bulkCategory.trim(),
        bucket: bulkBucket,
        isTransfer: bulkIsTransfer || bulkBucket === 'transfer',
      });
      if (bulkSnapshots.length > 0) {
        pushUndo({
          kind: 'update_many',
          label: `Bulk categorize ${res.updatedCount} transaction${res.updatedCount === 1 ? '' : 's'}`,
          snapshots: bulkSnapshots,
        });
      }
      setSelectedIds(new Set());
      notify(
        `Updated ${res.updatedCount} transaction${res.updatedCount === 1 ? '' : 's'} to ${bulkCategory.trim()}.`,
        'success',
      );
      if (bulkMerchantName) void offerRule(bulkMerchantName, bulkCategory.trim(), bulkBucket);
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Bulk categorize failed', 'error');
    } finally {
      setSavingBulk(false);
    }
  };

  // Add / Edit Transaction Modal handlers
  const openCreateTxModalForAccount = useCallback(
    (preferredAccountId?: string) => {
      const targetAccId = preferredAccountId || accountFilter;
      const defaultAcc =
        (targetAccId ? accountsById[targetAccId] : undefined) ??
        accounts.find((a) => !a.isHidden) ??
        accounts[0];
      setTxModal({
        open: true,
        editingId: null,
        accountId: defaultAcc?.id ?? '',
        date: workspace === 'demo' ? '2026-12-11' : getTodayIso(),
        direction: 'expense',
        amountAbs: '',
        currency: defaultAcc?.currency ?? 'CAD',
        merchant: '',
        description: '',
        category: 'Groceries',
        bucket: 'needs',
        auditTag: null,
        isTransfer: false,
        isRecurring: false,
        pending: false,
        notes: '',
      });
    },
    [accountFilter, accounts, accountsById, workspace],
  );

  const openCreateTxModal = () => {
    openCreateTxModalForAccount();
  };

  const openEditTxModal = (tx: Transaction) => {
    setTxModal({
      open: true,
      editingId: tx.id,
      accountId: tx.accountId,
      date: tx.date,
      direction: tx.amount >= 0 ? 'income' : 'expense',
      amountAbs: String(Math.abs(tx.amount)),
      currency: tx.currency,
      merchant: tx.merchant,
      description: tx.description,
      category: tx.category,
      bucket: tx.bucket,
      auditTag: tx.auditTag ?? null,
      isTransfer: tx.isTransfer,
      isRecurring: tx.isRecurring,
      pending: tx.pending,
      notes: tx.notes ?? '',
    });
  };

  const handleSaveTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!txModal.accountId) {
      notify('Please select an account first.', 'error');
      return;
    }
    const rawAmount = Number(txModal.amountAbs);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      notify('Please enter an amount greater than 0.', 'error');
      return;
    }
    if (!txModal.description.trim() && !txModal.merchant.trim()) {
      notify('Description or merchant is required.', 'error');
      return;
    }

    const signedAmount =
      txModal.direction === 'expense' ? -Math.abs(rawAmount) : Math.abs(rawAmount);
    const description = txModal.description.trim() || txModal.merchant.trim();
    const merchant = txModal.merchant.trim() || description;
    const isTransfer = txModal.isTransfer || txModal.bucket === 'transfer';

    setSavingTx(true);
    try {
      const payload: CreateTransactionRequest = {
        accountId: txModal.accountId,
        date: txModal.date,
        description,
        merchant,
        amount: Math.round((signedAmount + Number.EPSILON) * 100) / 100,
        currency: txModal.currency,
        category: txModal.category.trim() || (signedAmount > 0 ? 'Income' : 'Uncategorized'),
        bucket: isTransfer && txModal.bucket !== 'savings' ? 'transfer' : txModal.bucket,
        auditTag: txModal.auditTag ?? null,
        isTransfer,
        isRecurring: txModal.isRecurring,
        pending: txModal.pending,
        notes: txModal.notes.trim() ? txModal.notes.trim() : null,
      };
      if (txModal.editingId) {
        const previousTx = transactions.find((t) => t.id === txModal.editingId);
        await api.transactions.update(txModal.editingId, payload);
        if (previousTx) {
          pushUndo({
            kind: 'update_many',
            label: `Edit "${previousTx.merchant || previousTx.description}"`,
            snapshots: [
              {
                id: previousTx.id,
                patch: {
                  accountId: previousTx.accountId,
                  date: previousTx.date,
                  description: previousTx.description,
                  merchant: previousTx.merchant,
                  amount: previousTx.amount,
                  currency: previousTx.currency,
                  category: previousTx.category,
                  bucket: previousTx.bucket,
                  isTransfer: previousTx.isTransfer,
                  isRecurring: previousTx.isRecurring,
                  pending: previousTx.pending,
                  notes: previousTx.notes ?? null,
                  auditTag: previousTx.auditTag ?? null,
                },
              },
            ],
          });
        }
        notify('Transaction updated.', 'success');
      } else {
        const created = await api.transactions.create(payload);
        pushUndo({
          kind: 'delete_created',
          label: `Add "${payload.merchant || payload.description}"`,
          id: created.transaction.id,
        });
        notify('Transaction added to ledger.', 'success');
      }
      setTxModal((prev) => ({ ...prev, open: false }));
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to save transaction', 'error');
    } finally {
      setSavingTx(false);
    }
  };

  const handleConfirmDeleteTx = async () => {
    if (!deleteTxTarget) return;
    const deletedSnapshot: CreateTransactionRequest = {
      accountId: deleteTxTarget.accountId,
      date: deleteTxTarget.date,
      description: deleteTxTarget.description,
      merchant: deleteTxTarget.merchant,
      amount: deleteTxTarget.amount,
      currency: deleteTxTarget.currency,
      category: deleteTxTarget.category,
      bucket: deleteTxTarget.bucket,
      isTransfer: deleteTxTarget.isTransfer,
      isRecurring: deleteTxTarget.isRecurring,
      pending: deleteTxTarget.pending,
      notes: deleteTxTarget.notes ?? null,
      auditTag: deleteTxTarget.auditTag ?? null,
    };
    const deletedLabel = `Delete "${deleteTxTarget.merchant || deleteTxTarget.description}"`;
    setDeletingTx(true);
    try {
      await api.transactions.remove(deleteTxTarget.id);
      pushUndo({
        kind: 'recreate_deleted',
        label: deletedLabel,
        payload: deletedSnapshot,
      });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(deleteTxTarget.id);
        return next;
      });
      setDeleteTxTarget(null);
      notify('Transaction deleted.', 'success');
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to delete transaction', 'error');
    } finally {
      setDeletingTx(false);
    }
  };

  const openSplitTxModal = (tx: Transaction) => {
    const absTotal = Math.abs(tx.amount);
    const half = Math.round((absTotal / 2) * 100) / 100;
    const remainder = Math.round((absTotal - half) * 100) / 100;
    setSplitTxTarget(tx);
    setSplitLines([
      {
        amount: half.toFixed(2),
        category: tx.category,
        bucket: tx.bucket,
        notes: tx.notes ?? '',
      },
      {
        amount: remainder.toFixed(2),
        category: tx.category,
        bucket: tx.bucket,
        notes: '',
      },
    ]);
  };

  const splitSummary = useMemo(() => {
    if (!splitTxTarget) return { targetAbs: 0, allocated: 0, remaining: 0, isValid: false };
    const targetAbs = Math.round(Math.abs(splitTxTarget.amount) * 100) / 100;
    const allocated =
      Math.round(
        splitLines.reduce((sum, line) => sum + (Number(line.amount) || 0), 0) * 100,
      ) / 100;
    const remaining = Math.round((targetAbs - allocated) * 100) / 100;
    const allPositive = splitLines.every((line) => Number(line.amount) > 0 && line.category.trim().length > 0);
    return {
      targetAbs,
      allocated,
      remaining,
      isValid: splitLines.length >= 2 && allPositive && Math.abs(remaining) <= 0.01,
    };
  }, [splitLines, splitTxTarget]);

  const handleConfirmSplitTx = async () => {
    if (!splitTxTarget || !splitSummary.isValid) return;
    const sign = splitTxTarget.amount < 0 ? -1 : 1;
    const splits: SplitTransactionLine[] = splitLines.map((line) => ({
      amount: Math.round(Number(line.amount) * sign * 100) / 100,
      category: line.category.trim(),
      bucket: line.bucket,
      notes: line.notes.trim() || null,
    }));
    setSavingSplit(true);
    try {
      await api.transactions.split(splitTxTarget.id, { splits });
      notify(`Transaction split into ${splits.length} entries.`, 'success');
      setSplitTxTarget(null);
      setSplitLines([]);
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to split transaction', 'error');
    } finally {
      setSavingSplit(false);
    }
  };

  const handleUndo = useCallback(async () => {
    if (undoing || undoStack.length === 0) return;
    const entry = undoStack[undoStack.length - 1];
    setUndoing(true);
    try {
      if (entry.kind === 'update_many') {
        await Promise.all(entry.snapshots.map((s) => api.transactions.update(s.id, s.patch)));
      } else if (entry.kind === 'delete_created') {
        await api.transactions.remove(entry.id);
      } else if (entry.kind === 'recreate_deleted') {
        await api.transactions.create(entry.payload);
      }
      setUndoStack((prev) => prev.slice(0, -1));
      notify(`Undid: ${entry.label}`, 'info');
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to undo last action', 'error');
    } finally {
      setUndoing(false);
    }
  }, [bumpRefresh, loadTransactions, notify, undoStack, undoing]);

  // Auto-Categorization Rules handlers
  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const pattern = ruleForm.pattern.trim();
    if (!pattern) {
      notify('Rule match pattern is required.', 'error');
      return;
    }
    if (ruleForm.matchType === 'regex') {
      try {
        new RegExp(pattern, 'i');
      } catch {
        notify('Invalid regular expression syntax.', 'error');
        return;
      }
    }

    setSavingRule(true);
    try {
      const priorityNum = Math.max(0, Math.round(Number(ruleForm.priority) || 25));
      const payload: CreateRuleRequest = {
        pattern,
        matchType: ruleForm.matchType,
        category: ruleForm.category.trim() || 'Uncategorized',
        bucket: ruleForm.isTransfer && ruleForm.bucket !== 'savings' ? 'transfer' : ruleForm.bucket,
        merchantOverride: ruleForm.merchantOverride.trim() || null,
        isTransfer: ruleForm.isTransfer || ruleForm.bucket === 'transfer',
        priority: priorityNum,
        enabled: true,
      };
      const res = await api.transactions.createRule(payload);
      setRules((prev) =>
        [...prev, res.rule].sort((a, b) => a.priority - b.priority || a.pattern.localeCompare(b.pattern)),
      );
      setRuleForm((prev) => ({
        ...prev,
        pattern: '',
        merchantOverride: '',
      }));
      bumpRefresh();
      notify(`Added rule for "${pattern}".`, 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to create rule', 'error');
    } finally {
      setSavingRule(false);
    }
  };

  const handleToggleRule = async (rule: CategorizationRule) => {
    setTogglingRuleId(rule.id);
    let createdId: string | null = null;
    try {
      const res = await api.transactions.createRule({
        pattern: rule.pattern,
        matchType: rule.matchType,
        category: rule.category,
        bucket: rule.bucket,
        merchantOverride: rule.merchantOverride,
        isTransfer: rule.isTransfer,
        priority: rule.priority,
        enabled: !rule.enabled,
      });
      createdId = res.rule.id;
      await api.transactions.deleteRule(rule.id);
      setRules((prev) =>
        [...prev.filter((r) => r.id !== rule.id), res.rule].sort(
          (a, b) => a.priority - b.priority || a.pattern.localeCompare(b.pattern),
        ),
      );
      bumpRefresh();
      notify(
        `Rule "${rule.pattern}" ${res.rule.enabled ? 'enabled' : 'paused'}.`,
        'info',
      );
    } catch (err) {
      if (createdId) {
        await api.transactions.deleteRule(createdId).catch(() => {});
      }
      notify(err instanceof ApiError ? err.message : 'Failed to toggle rule', 'error');
    } finally {
      setTogglingRuleId(null);
    }
  };

  const handleDeleteRule = async (rule: CategorizationRule) => {
    setDeletingRuleId(rule.id);
    try {
      await api.transactions.deleteRule(rule.id);
      setRules((prev) => prev.filter((r) => r.id !== rule.id));
      bumpRefresh();
      notify(`Removed rule "${rule.pattern}".`, 'info');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to delete rule', 'error');
    } finally {
      setDeletingRuleId(null);
    }
  };

  const handleApplyRulesNow = async () => {
    setApplyingRules(true);
    try {
      const res = await api.transactions.applyRules();
      notify(
        `Applied rules & transfer pairing: ${res.updatedCount} transaction${res.updatedCount === 1 ? '' : 's'} updated.`,
        res.updatedCount > 0 ? 'success' : 'info',
      );
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to apply rules', 'error');
    } finally {
      setApplyingRules(false);
    }
  };

  // Per-profile category repertoire handlers
  const resetCategoryForm = useCallback(() => {
    setCatEditingId(null);
    setCatName('');
    setCatBucket('wants');
    setCatMonthlyLimit('0');
    setCatColor(CATEGORY_SWATCHES[0]);
  }, []);

  const openEditCategory = (cat: BudgetCategory) => {
    setCatEditingId(cat.id);
    setCatName(cat.name);
    setCatBucket(cat.bucket);
    setCatMonthlyLimit(String(cat.monthlyLimit ?? 0));
    setCatColor(cat.color || CATEGORY_SWATCHES[0]);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = catName.trim();
    if (!trimmed) {
      notify('Category name is required.', 'error');
      return;
    }
    const isBudgeted = catBucket === 'needs' || catBucket === 'wants' || catBucket === 'savings';
    const parsedLimit = isBudgeted ? Number(catMonthlyLimit) : 0;
    if (!Number.isFinite(parsedLimit) || parsedLimit < 0) {
      notify('Monthly limit must be 0 or greater.', 'error');
      return;
    }

    setSavingCategory(true);
    try {
      const payload: CreateBudgetCategoryRequest = {
        name: trimmed,
        bucket: catBucket,
        monthlyLimit: Math.round((parsedLimit + Number.EPSILON) * 100) / 100,
        color: catColor,
      };
      if (catEditingId) {
        await api.budget.updateCategory(catEditingId, payload);
        notify(`Updated category "${trimmed}".`, 'success');
      } else {
        await api.budget.createCategory(payload);
        notify(`Added category "${trimmed}" to your profile.`, 'success');
      }
      resetCategoryForm();
      bumpRefresh();
      await loadReferenceData();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to save category', 'error');
    } finally {
      setSavingCategory(false);
    }
  };

  const handleDeleteCategory = async (cat: BudgetCategory) => {
    setDeletingCategoryId(cat.id);
    try {
      await api.budget.deleteCategory(cat.id);
      if (catEditingId === cat.id) resetCategoryForm();
      notify(`Removed category "${cat.name}" from your profile.`, 'success');
      bumpRefresh();
      await loadReferenceData();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to delete category', 'error');
    } finally {
      setDeletingCategoryId(null);
    }
  };

  // ---- Needs review, rule prompt, duplicates, saved views, shortcuts ----
  const rulesRef = useRef<CategorizationRule[]>(rules);
  rulesRef.current = rules;

  const accountNameOf = (id: string) => accountsById[id]?.name ?? 'Unknown account';

  const reviewCurrent: ReviewQueueItem | undefined = reviewItems[0];
  const activeReviewSelection: ReviewSelection =
    reviewCurrent && reviewSelection.txId === reviewCurrent.transaction.id
      ? reviewSelection
      : defaultReviewSelection(reviewCurrent);

  const editingTx = useMemo<Transaction | null>(() => {
    if (!txModal.editingId) return null;
    return (
      transactions.find((t) => t.id === txModal.editingId) ??
      reviewItems.find((i) => i.transaction.id === txModal.editingId)?.transaction ??
      dupPairs
        .flatMap((p) => [p.a, p.b])
        .find((t) => t.id === txModal.editingId) ??
      null
    );
  }, [dupPairs, reviewItems, transactions, txModal.editingId]);

  const offerRule = async (merchantName: string, category: string, bucket: TransactionBucket) => {
    const merchant = merchantName.trim();
    if (!merchant || !category) return;
    const key = `${merchant.toLowerCase()}|${category.toLowerCase()}`;
    if (nudgedRef.current.has(key)) return;
    const seq = ++ruleSeqRef.current;
    try {
      const res = await api.transactions.rulePreview(merchant, category);
      if (seq !== ruleSeqRef.current) return;
      const pattern = (res.merchant || merchant).trim();
      const names = [merchant.toLowerCase(), pattern.toLowerCase()];
      const hasRule = rulesRef.current.some((r) => {
        const pat = r.pattern.trim().toLowerCase();
        if (!pat) return false;
        if (names.includes(pat)) return true;
        if (r.matchType === 'contains') return names.some((n) => n.includes(pat));
        if (r.matchType === 'regex') {
          try {
            const re = new RegExp(r.pattern, 'i');
            return names.some((n) => re.test(n));
          } catch {
            return false;
          }
        }
        return false;
      });
      if (res.matchCount === 0 && hasRule) return;
      nudgedRef.current.add(key);
      setRulePrompt({ merchant, bucket, pattern, category, matchCount: res.matchCount });
    } catch {
      // Prompt is optional; ignore preview failures
    }
  };

  const handleCreateRuleFromPrompt = async () => {
    if (!rulePrompt) return;
    const p = rulePrompt;
    setRulePromptBusy(true);
    try {
      const created = await api.transactions.createRule({
        pattern: p.pattern,
        matchType: 'contains',
        category: p.category,
        bucket: p.bucket,
        merchantOverride: null,
        isTransfer: p.bucket === 'transfer',
        priority: 25,
        enabled: true,
      });
      setRules((prev) =>
        [...prev, created.rule].sort(
          (a, b) => a.priority - b.priority || a.pattern.localeCompare(b.pattern),
        ),
      );
      let updated = 0;
      if (p.matchCount > 0) {
        const applied = await api.transactions.applyRules();
        updated = applied.updatedCount;
      }
      notify(
        updated > 0
          ? `Rule created for "${p.merchant}" — ${updated} transaction${updated === 1 ? '' : 's'} updated.`
          : `Rule created for "${p.merchant}".`,
        'success',
      );
      setRulePrompt(null);
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to create rule', 'error');
    } finally {
      setRulePromptBusy(false);
    }
  };

  const openReview = () => {
    setReviewOpen(true);
    void loadReview();
  };

  const reviewNext = () =>
    setReviewItems((prev) => (prev.length > 1 ? [...prev.slice(1), prev[0]] : prev));
  const reviewPrev = () =>
    setReviewItems((prev) =>
      prev.length > 1 ? [prev[prev.length - 1], ...prev.slice(0, -1)] : prev,
    );

  const selectReviewChip = (idx: number) => {
    if (!reviewCurrent || idx < 0 || idx >= reviewCurrent.suggestions.length) return;
    setReviewSelection({ txId: reviewCurrent.transaction.id, chip: idx, manual: null });
  };

  const selectReviewManual = (category: string) => {
    if (!reviewCurrent || !category) return;
    setReviewSelection({ txId: reviewCurrent.transaction.id, chip: null, manual: category });
  };

  const acceptReviewSelection = async () => {
    if (!reviewCurrent || reviewBusy) return;
    const tx = reviewCurrent.transaction;
    const sel = activeReviewSelection;
    let category: string | null = null;
    let bucket: TransactionBucket = tx.bucket;
    if (sel.manual !== null) {
      category = sel.manual;
      bucket = categoryBucketMap.get(sel.manual.toLowerCase()) ?? tx.bucket;
    } else if (sel.chip !== null && reviewCurrent.suggestions[sel.chip]) {
      category = reviewCurrent.suggestions[sel.chip].category;
      bucket = reviewCurrent.suggestions[sel.chip].bucket;
    }
    if (!category) return;
    setReviewBusy(true);
    try {
      const res = await api.transactions.acceptReview({ ids: [tx.id], category, bucket });
      pushUndo({
        kind: 'update_many',
        label: `Review "${txDisplayName(tx)}" as ${category}`,
        snapshots: [
          {
            id: tx.id,
            patch: { category: tx.category, bucket: tx.bucket, isTransfer: tx.isTransfer },
          },
        ],
      });
      setReviewItems((prev) => prev.filter((i) => i.transaction.id !== tx.id));
      setPendingCount(res.pendingCount);
      notify(`"${txDisplayName(tx)}" categorized as ${category}.`, 'success');
      void offerRule(txDisplayName(tx), category, bucket);
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to accept suggestion', 'error');
    } finally {
      setReviewBusy(false);
    }
  };

  const handleMarkReviewTransfer = async () => {
    if (!reviewCurrent || reviewBusy) return;
    const tx = reviewCurrent.transaction;
    const nextBucket: TransactionBucket = tx.bucket === 'savings' ? 'savings' : 'transfer';
    setReviewBusy(true);
    try {
      await api.transactions.update(tx.id, { isTransfer: true, bucket: nextBucket });
      pushUndo({
        kind: 'update_many',
        label: `Mark "${txDisplayName(tx)}" as transfer`,
        snapshots: [
          {
            id: tx.id,
            patch: { category: tx.category, bucket: tx.bucket, isTransfer: tx.isTransfer },
          },
        ],
      });
      setReviewItems((prev) => prev.filter((i) => i.transaction.id !== tx.id));
      setPendingCount((c) => Math.max(0, c - 1));
      notify(`Marked "${txDisplayName(tx)}" as internal transfer.`, 'info');
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to mark as transfer', 'error');
    } finally {
      setReviewBusy(false);
    }
  };

  const handleKeepBoth = async (pair: DuplicatePair) => {
    setDupBusyId(pair.id);
    try {
      await Promise.all([
        api.transactions.dismissDuplicate(pair.a.id),
        api.transactions.dismissDuplicate(pair.b.id),
      ]);
      setDupPairs((prev) => prev.filter((p) => p.id !== pair.id));
      notify('Marked both transactions as not duplicates.', 'success');
      bumpRefresh();
      await loadTransactions();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to dismiss duplicate', 'error');
    } finally {
      setDupBusyId(null);
    }
  };

  // Saved views
  const currentViewFilters = useMemo(
    () =>
      normalizeViewFilters({
        from: fromDate,
        to: toDate,
        accountId: accountFilter,
        category: categoryFilter,
        categories: categoriesFilter.length > 0 ? categoriesFilter.join(',') : '',
        bucket: bucketFilter === 'all' ? '' : bucketFilter,
        auditTag: auditFilter === 'all' ? '' : auditFilter,
        direction: directionFilter,
        search: searchInput,
        includeTransfers,
        reviewState: reviewStateFilter,
        pendingOnly,
        recurringOnly,
      }),
    [
      accountFilter,
      auditFilter,
      bucketFilter,
      categoriesFilter,
      categoryFilter,
      directionFilter,
      fromDate,
      includeTransfers,
      pendingOnly,
      recurringOnly,
      reviewStateFilter,
      searchInput,
      toDate,
    ],
  );

  const allViews = useMemo(() => [...BUILT_IN_VIEWS, ...savedViews], [savedViews]);

  const activeViewId = useMemo(() => {
    const cur = JSON.stringify(currentViewFilters);
    return allViews.find((v) => JSON.stringify(normalizeViewFilters(v.filters)) === cur)?.id ?? null;
  }, [allViews, currentViewFilters]);

  const applyView = useCallback(
    (view: SavedTransactionView) => {
      const f = view.filters;
      const bucket = viewStr(f.bucket);
      const audit = viewStr(f.auditTag);
      const dir = viewStr(f.direction);
      const search = viewStr(f.search);
      const cats = parseCategoriesParam(viewStr(f.categories));
      setFromDate(typeof f.from === 'string' ? f.from : defaultMonthRange.from);
      setToDate(typeof f.to === 'string' ? f.to : defaultMonthRange.to);
      setAccountFilter(viewStr(f.accountId));
      setCategoryFilter(cats.length <= 1 ? viewStr(f.category) || (cats[0] ?? '') : '');
      setCategoriesFilter(cats.length > 1 ? cats : []);
      setBucketFilter(isValidBucketParam(bucket) ? bucket : 'all');
      setAuditFilter(isValidAuditFilterParam(audit) ? audit : 'all');
      setDirectionFilter(isValidDirectionParam(dir) ? dir : '');
      setSearchInput(search);
      setDebouncedSearch(search.trim());
      setIncludeTransfers(f.includeTransfers !== false);
      const rs = viewStr(f.reviewState);
      setReviewStateFilter(rs === 'pending' || rs === 'done' ? rs : '');
      setPendingOnly(f.pendingOnly === true);
      setRecurringOnly(f.recurringOnly === true);
      setImportBatchIdFilter('');
      setTargetTxId('');
    },
    [defaultMonthRange.from, defaultMonthRange.to],
  );

  const openCreateTxModalRef = useRef(openCreateTxModalForAccount);
  openCreateTxModalRef.current = openCreateTxModalForAccount;

  // Sync external URL changes (navigation / Back / Forward / alert click) -> React state
  useEffect(() => {
    if (lastWrittenSearchRef.current === searchKey) {
      return;
    }
    lastWrittenSearchRef.current = null;
    const parsed = parseTransactionsSearchParams(searchParams, defaultMonthRange);
    skipNextUrlWriteRef.current = true;
    setSearchInput(parsed.search);
    setDebouncedSearch(parsed.search.trim());
    setAccountFilter(parsed.accountId);
    setCategoryFilter(parsed.category);
    setCategoriesFilter(parsed.categories);
    setBucketFilter(parsed.bucket);
    setAuditFilter(parsed.auditTag);
    setDirectionFilter(parsed.direction);
    setIncludeTransfers(parsed.includeTransfers);
    setReviewStateFilter(parsed.reviewState);
    setPendingOnly(parsed.pendingOnly);
    setRecurringOnly(parsed.recurringOnly);
    setImportBatchIdFilter(parsed.importBatchId);
    setTargetTxId(parsed.txId);
    setFromDate(parsed.from);
    setToDate(parsed.to);
    setReviewOpen(parsed.reviewOpen);
    if (parsed.reviewOpen) void loadReview();
    setDupsOpen(parsed.duplicatesOpen);
    setRulesOpen(parsed.rulesOpen);
    if (parsed.rulePattern) {
      setRuleForm((prev) => ({ ...prev, pattern: parsed.rulePattern }));
    }
    if (parsed.categoriesModalOpen) {
      resetCategoryForm();
      setCategoriesOpen(true);
    } else {
      setCategoriesOpen(false);
    }
    if (parsed.addModalOpen) {
      openCreateTxModalRef.current(parsed.accountId);
    } else if (!txModalEditingIdRef.current) {
      setTxModal((prev) => (prev.open && !prev.editingId ? { ...prev, open: false } : prev));
    }
    pendingUrlViewRef.current = parsed.view || null;
  }, [
    defaultMonthRange,
    loadReview,
    resetCategoryForm,
    searchKey,
    searchParams,
  ]);

  // Apply ?view=<id> once saved views are available
  useEffect(() => {
    const viewId = pendingUrlViewRef.current;
    if (!viewId) return;
    const found = allViews.find((v) => v.id === viewId);
    if (found) {
      pendingUrlViewRef.current = null;
      if (activeViewId !== viewId) {
        applyView(found);
      }
      return;
    }
    if (viewsLoaded) {
      pendingUrlViewRef.current = null;
    }
  }, [activeViewId, allViews, applyView, viewsLoaded]);

  // Sync in-page filter/modal edits -> URL via replaceState (no noisy history entries)
  useEffect(() => {
    if (skipNextUrlWriteRef.current) {
      skipNextUrlWriteRef.current = false;
      return;
    }
    if (pendingUrlViewRef.current) {
      return;
    }

    const params = new URLSearchParams();
    if (debouncedSearch) params.set('search', debouncedSearch);
    if (accountFilter) params.set('accountId', accountFilter);
    if (categoriesFilter.length > 0) {
      params.set('categories', categoriesFilter.join(','));
    } else if (categoryFilter) {
      params.set('category', categoryFilter);
    }
    if (bucketFilter !== 'all') params.set('bucket', bucketFilter);
    if (auditFilter !== 'all') params.set('auditTag', auditFilter);
    if (directionFilter) params.set('direction', directionFilter);
    if (!includeTransfers) params.set('includeTransfers', '0');
    if (reviewStateFilter) params.set('reviewState', reviewStateFilter);
    if (pendingOnly) params.set('pending', '1');
    if (recurringOnly) params.set('recurring', '1');
    if (importBatchIdFilter) params.set('importBatchId', importBatchIdFilter);
    if (targetTxId) params.set('txId', targetTxId);

    const urlMonth = (searchParams.get('month') ?? '').trim();
    const urlMonthRange = urlMonth ? getMonthRangeForDate(urlMonth) : null;
    const hasEntityDeepLink = Boolean(
      accountFilter ||
        targetTxId ||
        debouncedSearch ||
        importBatchIdFilter ||
        reviewStateFilter === 'pending' ||
        pendingOnly ||
        recurringOnly,
    );

    if (urlMonthRange && urlMonthRange.from === fromDate && urlMonthRange.to === toDate) {
      params.set('month', urlMonth);
    } else if (fromDate === defaultMonthRange.from && toDate === defaultMonthRange.to) {
      if (hasEntityDeepLink) {
        params.set('from', fromDate);
        params.set('to', toDate);
      }
    } else if (fromDate === '' && toDate === '') {
      if (!hasEntityDeepLink) {
        params.set('from', '');
        params.set('to', '');
      }
    } else {
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
    }

    if (activeViewId) params.set('view', activeViewId);
    if (reviewOpen) params.set('review', '1');
    if (dupsOpen) params.set('duplicates', '1');
    if (rulesOpen) {
      params.set('rules', '1');
      const urlRulePat = (searchParams.get('rulePattern') ?? '').trim();
      if (urlRulePat && ruleForm.pattern.trim() === urlRulePat) {
        params.set('rulePattern', urlRulePat);
      }
    }
    if (categoriesOpen) params.set('categoriesModal', '1');
    if (txModal.open && !txModal.editingId) params.set('add', '1');

    const nextStr = params.toString();
    if (nextStr !== searchKey) {
      lastWrittenSearchRef.current = nextStr;
      setSearchParams(params, { replace: true });
    }
  }, [
    accountFilter,
    activeViewId,
    auditFilter,
    bucketFilter,
    categoriesFilter,
    categoriesOpen,
    categoryFilter,
    debouncedSearch,
    defaultMonthRange.from,
    defaultMonthRange.to,
    directionFilter,
    dupsOpen,
    fromDate,
    importBatchIdFilter,
    includeTransfers,
    pendingOnly,
    recurringOnly,
    reviewOpen,
    reviewStateFilter,
    ruleForm.pattern,
    rulesOpen,
    searchKey,
    searchParams,
    setSearchParams,
    targetTxId,
    toDate,
    txModal.editingId,
    txModal.open,
  ]);

  const persistViews = async (nextUserViews: SavedTransactionView[]) => {
    const seq = ++viewsSeqRef.current;
    setSavedViews(nextUserViews);
    try {
      const res = await api.transactions.saveViews(nextUserViews);
      if (seq !== viewsSeqRef.current) return;
      setSavedViews(res.views.filter((v) => !v.builtIn));
    } catch (err) {
      if (seq !== viewsSeqRef.current) return;
      notify(err instanceof ApiError ? err.message : 'Failed to save views', 'error');
      void loadViews();
    }
  };

  const saveCurrentView = () => {
    const name = window.prompt('Name this view')?.trim();
    if (!name) return;
    const filters: SavedTransactionView['filters'] = { ...currentViewFilters };
    const view: SavedTransactionView = {
      id: `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      filters,
    };
    void persistViews([...savedViews, view]);
    notify(`Saved view "${name}".`, 'success');
  };

  const renameView = (view: SavedTransactionView) => {
    const name = window.prompt('Rename view', view.name)?.trim();
    if (!name || name === view.name) return;
    void persistViews(savedViews.map((v) => (v.id === view.id ? { ...v, name } : v)));
  };

  const deleteView = (view: SavedTransactionView) => {
    if (!window.confirm(`Delete view "${view.name}"?`)) return;
    void persistViews(savedViews.filter((v) => v.id !== view.id));
  };

  // Keyboard shortcuts (review card open or ledger focused)
  const otherModalOpen =
    txModal.open ||
    splitTxTarget !== null ||
    deleteTxTarget !== null ||
    dupsOpen ||
    categoriesOpen ||
    rulesOpen;

  const kbdRef = useRef({
    blocked: false,
    reviewOpen: false,
    hasChips: 0,
    next: () => {},
    prev: () => {},
    pickChip: (_idx: number) => {},
    accept: () => {},
    split: () => {},
    edit: () => {},
    skip: () => {},
    listMove: (_dir: 1 | -1) => {},
    listSplit: () => {},
    listEdit: () => {},
    toggleSheet: () => {},
  });
  kbdRef.current = {
    blocked: otherModalOpen,
    reviewOpen,
    hasChips: reviewCurrent?.suggestions.length ?? 0,
    next: reviewNext,
    prev: reviewPrev,
    pickChip: selectReviewChip,
    accept: () => void acceptReviewSelection(),
    split: () => reviewCurrent && openSplitTxModal(reviewCurrent.transaction),
    edit: () => reviewCurrent && openEditTxModal(reviewCurrent.transaction),
    skip: reviewNext,
    listMove: (dir) => {
      if (transactions.length === 0) return;
      const idx = transactions.findIndex((t) => t.id === focusedTxId);
      const nextIdx =
        idx < 0 ? (dir === 1 ? 0 : transactions.length - 1) : Math.min(Math.max(idx + dir, 0), transactions.length - 1);
      setFocusedTxId(transactions[nextIdx].id);
    },
    listSplit: () => {
      const tx = transactions.find((t) => t.id === focusedTxId);
      if (tx) openSplitTxModal(tx);
    },
    listEdit: () => {
      const tx = transactions.find((t) => t.id === focusedTxId);
      if (tx) openEditTxModal(tx);
    },
    toggleSheet: () => setShortcutsOpen((v) => !v),
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      const k = kbdRef.current;
      if (k.blocked) return;
      const target = e.target as HTMLElement | null;
      const listFocused =
        !!listRef.current && !!target && target !== document.body && listRef.current.contains(target);
      if (!k.reviewOpen && !listFocused) return;

      const key = e.key;
      if (key === '?') {
        e.preventDefault();
        k.toggleSheet();
        return;
      }
      const lower = key.toLowerCase();
      if (k.reviewOpen) {
        if (lower === 'j') k.next();
        else if (lower === 'k') k.prev();
        else if (/^[1-9]$/.test(key)) {
          if (Number(key) <= k.hasChips) k.pickChip(Number(key) - 1);
        } else if (key === 'Enter') {
          if (target?.closest('button, a')) return;
          k.accept();
        } else if (lower === 's') k.split();
        else if (lower === 'e') k.edit();
        else if (lower === 'x') k.skip();
        else return;
        e.preventDefault();
        return;
      }
      if (lower === 'j') k.listMove(1);
      else if (lower === 'k') k.listMove(-1);
      else if (lower === 's') k.listSplit();
      else if (lower === 'e') k.listEdit();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!focusedTxId) return;
    const candidates = document.querySelectorAll<HTMLElement>('[data-tx-id]');
    for (const el of candidates) {
      if (el.dataset.txId === focusedTxId && el.offsetParent !== null) {
        el.scrollIntoView({ block: 'nearest' });
        break;
      }
    }
  }, [focusedTxId]);

  const startRow = totalCount === 0 ? 0 : 1;
  const endRow = transactions.length;
  const hasMore = transactions.length < totalCount;

  return (
    <div className="stack-lg">
      {/* Page Header */}
      <div className="page-floating-actions-bar page-floating-actions-bar--wide">
        <div className="tx-floating-stack">
          <div className="page-glass-pill">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void handleUndo()}
              disabled={undoStack.length === 0 || undoing}
              title={
                undoStack.length > 0
                  ? `Undo: ${undoStack[undoStack.length - 1].label}`
                  : 'Nothing to undo'
              }
            >
              <Undo2 size={14} />
              <span>{undoing ? 'Undoing…' : 'Undo'}</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                resetCategoryForm();
                setCategoriesOpen(true);
              }}
            >
              <Tag size={14} />
              <span>Categories ({budgetCategories.length})</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setRulesOpen(true)}
            >
              <SlidersHorizontal size={14} />
              <span>Rules ({rules.length})</span>
            </button>
            <a
              className="btn btn-secondary btn-sm"
              href={api.transactions.exportCsvUrl({
                search: debouncedSearch || undefined,
                accountId: accountFilter || undefined,
                category: categoriesFilter.length === 0 ? categoryFilter || undefined : undefined,
                categories: categoriesFilter.length > 0 ? categoriesFilter : undefined,
                bucket: bucketFilter === 'all' ? undefined : bucketFilter,
                auditTag: auditFilter === 'all' ? undefined : auditFilter,
                direction: directionFilter || undefined,
                pendingOnly: pendingOnly ? true : undefined,
                recurringOnly: recurringOnly ? true : undefined,
                importBatchId: importBatchIdFilter || undefined,
                txId: targetTxId || undefined,
                includeTransfers,
                ...(reviewStateFilter ? { reviewState: reviewStateFilter } : {}),
                from: fromDate || undefined,
                to: toDate || undefined,
              })}
              download
              title="Download filtered transactions as CSV"
            >
              <Download size={14} />
              <span>Export CSV</span>
            </a>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={openCreateTxModal}
            >
              <Plus size={14} />
              <span>Add Transaction</span>
            </button>
            <DateRangePopover
              variant="primary"
              fromDate={fromDate}
              toDate={toDate}
              onChangeRange={(nextFrom, nextTo) => {
                setFromDate(nextFrom);
                setToDate(nextTo);
              }}
              ariaLabel="Filter by month or custom date range"
            />
          </div>

          <div className="tx-glass-sublinks" aria-label="Related sections">
            <Link
              to={buildAccountsHref({ tab: 'import' })}
              className="inline-jump-link tx-glass-jump-link"
              title="Import CSV or OFX statement in Accounts & Sync"
            >
              <Upload size={11} />
              <span>Import</span>
            </Link>
            <Link
              to={buildAccountsHref({ tab: 'sync' })}
              className="inline-jump-link tx-glass-jump-link"
              title="Manage bank connections & auto-sync"
            >
              <RefreshCw size={11} />
              <span>Sync</span>
            </Link>
            <Link
              to={buildBudgetHref({ month: activeMonth })}
              className="inline-jump-link tx-glass-jump-link"
              title={`Open ${activeMonth} in Budget`}
            >
              <PieChart size={11} />
              <span>Budget</span>
            </Link>
          </div>
        </div>
      </div>

      <div className="page-header page-header--glass-wide">
        <div className="page-header-copy">
          <div className="page-title-row">
            <PageBackButton />
            <h1 className="page-title">Transactions</h1>
          </div>
          <p className="page-subtitle">
            Searchable ledger across NBC &amp; NBDB accounts with inline categorization, transfer deduplication, and merchant rules.
          </p>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="tx-summary-grid">
        <KpiCard
          label="Total Inflows (CAD)"
          value={<MoneyText amount={totalInflowCad} colorize />}
          subtitle={
            directionFilter === 'inflow'
              ? 'Filtered: Inflows only (click to clear)'
              : includeTransfers
                ? 'Includes transfers'
                : 'Transfers excluded'
          }
          className={directionFilter === 'inflow' ? 'tx-kpi-active' : undefined}
          onClick={() => setDirectionFilter((prev) => (prev === 'inflow' ? '' : 'inflow'))}
          title={
            directionFilter === 'inflow'
              ? 'Showing inflows only — click to clear direction filter'
              : 'Filter ledger to inflows only'
          }
        />
        <KpiCard
          label="Total Outflows (CAD)"
          value={<MoneyText amount={totalOutflowCad} />}
          subtitle={
            directionFilter === 'outflow'
              ? 'Filtered: Outflows only (click to clear)'
              : includeTransfers
                ? 'Includes transfers'
                : 'Transfers excluded'
          }
          className={directionFilter === 'outflow' ? 'tx-kpi-active' : undefined}
          onClick={() => setDirectionFilter((prev) => (prev === 'outflow' ? '' : 'outflow'))}
          title={
            directionFilter === 'outflow'
              ? 'Showing outflows only — click to clear direction filter'
              : 'Filter ledger to outflows only'
          }
          action={
            <Link
              to={buildBudgetHref({ month: activeMonth })}
              className="inline-jump-link"
              title="Open spending breakdown in Budget"
              aria-label="Open Budget"
            >
              <span>Budget</span>
              <ArrowUpRight size={11} />
            </Link>
          }
        />
        <KpiCard
          label="Net Cash Flow (CAD)"
          value={<MoneyText amount={netCashFlowCad} signed colorize />}
          subtitle="Filtered inflows − outflows"
          to={buildBudgetHref({ month: activeMonth })}
          title={`View ${activeMonth} cash flow & allocation in Budget`}
        />
        <KpiCard
          label="Transactions"
          value={<span className="tabular-nums">{formatNumber(totalCount, 0)}</span>}
          subtitle={
            totalCount > 0
              ? `Showing ${startRow}–${endRow}`
              : 'No matching entries'
          }
          onClick={() => {
            if (hasActiveFilters) {
              resetFilters();
            }
            listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          title={hasActiveFilters ? 'Reset all filters and jump to ledger' : 'Scroll to ledger'}
        />
      </div>

      <RecommendationsBox
        title="Ledger Recommendations"
        subtitle="Cleanup, transfer pairing, and spending insights from your visible transactions"
        items={buildTransactionRecommendations(
          transactions,
          rules,
          totalInflowCad,
          totalOutflowCad,
          {
            onFilterUncategorized: (cat) => {
              setCategoryFilter(cat);
              setCategoriesFilter([]);
              setIncludeTransfers(false);
            },
            onApplyRules: () => {
              void handleApplyRulesNow();
            },
            onShowTransfersOnly: () => {
              setIncludeTransfers(true);
              setBucketFilter('transfer');
            },
            onCreateRuleForMerchant: (merchantPattern, suggestedCategory) => {
              const mappedCat = suggestedCategory || knownCategories[0] || 'Shopping';
              const mappedBucket = categoryBucketMap.get(mappedCat.toLowerCase()) ?? 'wants';
              setRuleForm({
                pattern: merchantPattern,
                matchType: 'contains',
                category: mappedCat,
                bucket: mappedBucket,
                merchantOverride: merchantPattern,
                isTransfer: mappedBucket === 'transfer',
                priority: '25',
              });
              setRulesOpen(true);
            },
            onShowPendingOnly: () => {
              setReviewStateFilter('pending');
              setFromDate('');
              setToDate('');
              setIncludeTransfers(true);
            },
            onFilterMerchantWants: (merchant) => {
              setSearchInput(merchant);
              setDebouncedSearch(merchant.trim());
              setBucketFilter('wants');
              setIncludeTransfers(false);
            },
          },
          { pendingReviewCount: pendingCount, budgetSplit },
        ).map((rec) => {
          const txs = rec.relatedTransactions;
          if (!txs || txs.length === 0) return rec;
          return {
            ...rec,
            expandLabel: `${txs.length} ${txs.length === 1 ? 'transaction' : 'transactions'}`,
            renderExpanded: () => (
              <div className="recommendation-tx-list">
                {txs.map((tx) => {
                  const rowBusy = updatingRowIds.has(tx.id);
                  const account = accountsById[tx.accountId];
                  const accountName = account?.name ?? tx.accountName ?? 'Account';
                  return (
                    <div key={tx.id} className="recommendation-tx-row">
                      <div className="recommendation-tx-meta">
                        <span className="recommendation-tx-date tabular-nums">
                          {formatDate(tx.date, 'short')}
                        </span>
                        <button
                          type="button"
                          className="tx-inline-link-btn recommendation-tx-name"
                          onClick={() => jumpToTransactionRow(tx.id)}
                          title={`Jump to "${txDisplayName(tx)}" in ledger${tx.description && tx.merchant && tx.description !== tx.merchant ? ` (${tx.description})` : ''}`}
                        >
                          {txDisplayName(tx)}
                        </button>
                        <span className="tx-badge-with-jump">
                          <StatusBadge
                            tone={accountFilter === tx.accountId ? 'positive' : 'neutral'}
                            label={accountName}
                            onClick={() =>
                              setAccountFilter((prev) => (prev === tx.accountId ? '' : tx.accountId))
                            }
                            title={`Filter ledger by ${accountName}`}
                          />
                          <Link
                            to={getAccountDestinationHref(account, tx.accountId)}
                            className="inline-jump-link"
                            title={`Open ${accountName}`}
                            aria-label={`Open ${accountName}`}
                          >
                            <ArrowUpRight size={11} />
                          </Link>
                        </span>
                      </div>

                      <div className="recommendation-tx-controls">
                        <select
                          className="select select-sm recommendation-tx-cat-select"
                          value={tx.category}
                          disabled={rowBusy}
                          aria-label={`Category for ${tx.merchant || tx.description}`}
                          onChange={(e) => void handleInlineCategoryChange(tx, e.target.value)}
                        >
                          {!knownCategories.includes(tx.category) ? (
                            <option value={tx.category}>{tx.category}</option>
                          ) : null}
                          {knownCategories.map((cat) => (
                            <option key={cat} value={cat}>
                              {formatCategoryOptionLabel(cat)}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          className={`btn btn-sm ${tx.isTransfer ? 'btn-primary' : 'btn-secondary'}`}
                          disabled={rowBusy}
                          onClick={() => void handleToggleTransfer(tx)}
                          title={
                            tx.isTransfer
                              ? 'Currently marked as Transfer. Click to unmark.'
                              : 'Mark as internal transfer'
                          }
                        >
                          <ArrowLeftRight size={13} />
                          <span>{tx.isTransfer ? 'Transfer' : 'Mark Transfer'}</span>
                        </button>

                        <span className="recommendation-tx-amount tabular-nums">
                          <MoneyText amount={tx.amountCad} signed colorize />
                        </span>

                        <button
                          type="button"
                          className="btn btn-ghost btn-icon btn-sm"
                          onClick={() => openEditTxModal(tx)}
                          aria-label={`Edit ${tx.merchant || tx.description}`}
                          title="Edit transaction"
                        >
                          <Pencil size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ),
          };
        })}
      />

      {pendingCount > 0 ? (
        <div className="rv-banner" role="region" aria-label="Needs review">
          <div className="rv-banner-left">
            <span className="rv-banner-icon">
              <ListChecks size={16} />
            </span>
            <div className="rv-banner-copy">
              <span className="rv-banner-title">
                Needs review <span className="rv-pill tabular-nums">{pendingCount}</span>
              </span>
              <span className="rv-banner-sub">
                Confirm categories for new transactions in a few clicks.
              </span>
            </div>
          </div>
          <div className="row-sm row-wrap">
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              onClick={() => setShortcutsOpen((v) => !v)}
            >
              <Keyboard size={15} />
            </button>
            <button
              type="button"
              className={`btn btn-sm ${reviewStateFilter === 'pending' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => {
                if (reviewStateFilter === 'pending') {
                  setReviewStateFilter('');
                } else {
                  setReviewStateFilter('pending');
                  setFromDate('');
                  setToDate('');
                  setIncludeTransfers(true);
                }
              }}
            >
              {reviewStateFilter === 'pending' ? 'Showing pending in ledger' : 'Filter in ledger'}
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={openReview}>
              Review now
            </button>
          </div>
        </div>
      ) : null}

      {/* Filter Toolbar */}
      <section className="card tx-toolbar-card" aria-label="Transaction filters">
        <div className="tx-filter-row">
          <div className="field">
            <label htmlFor="tx-search" className="field-label">
              Search
            </label>
            <div className="tx-search-wrap">
              <Search size={15} className="tx-search-icon" />
              <input
                id="tx-search"
                type="text"
                className="input input-sm tx-search-input"
                placeholder="Merchant, description, notes, or amount…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              {searchInput ? (
                <button
                  type="button"
                  className="tx-search-clear"
                  onClick={() => setSearchInput('')}
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              ) : null}
            </div>
          </div>

          <div className="field">
            <label htmlFor="tx-account-filter" className="field-label">
              Account
            </label>
            <select
              id="tx-account-filter"
              className="select select-sm"
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
            >
              <option value="">All Accounts</option>
              {visibleAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({acc.currency})
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="tx-category-filter" className="field-label">
              Category
            </label>
            <SearchableSelect
              id="tx-category-filter"
              value={
                categoriesFilter.length > 0
                  ? `${categoriesFilter[0]} (+${categoriesFilter.length - 1})`
                  : categoryFilter || 'All Categories'
              }
              options={['All Categories', ...knownCategories]}
              optionMeta={categoryOptionMeta}
              onChange={(next) => {
                setCategoriesFilter([]);
                setCategoryFilter(next === 'All Categories' ? '' : next);
              }}
              placeholder="All Categories"
              searchPlaceholder="Search categories…"
              ariaLabel="Filter by category"
            />
          </div>
        </div>

        <div className="tx-filter-bottom">
          <div className="tx-bucket-scroll">
            <SegmentedControl<BucketFilter>
              size="sm"
              ariaLabel="Filter by bucket"
              value={bucketFilter}
              onChange={(next) => {
                setBucketFilter(next);
                if (next === 'transfer' && !includeTransfers) {
                  setIncludeTransfers(true);
                }
              }}
              options={[
                { value: 'all', label: 'All' },
                { value: 'needs', label: 'Needs' },
                { value: 'wants', label: 'Wants' },
                { value: 'savings', label: 'Savings' },
                { value: 'income', label: 'Income' },
                { value: 'transfer', label: 'Transfer' },
              ]}
            />
          </div>

          <div className="row row-wrap">
            <ViewsMenu
              views={allViews}
              activeViewId={activeViewId}
              onApply={applyView}
              onSaveCurrent={saveCurrentView}
              onRename={renameView}
              onDelete={deleteView}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setDupsOpen(true)}
              title="Review possible duplicate transactions"
            >
              <Copy size={14} />
              <span>Duplicates ({dupPairs.length})</span>
            </button>
            <select
              className="select select-sm"
              style={{ width: 138 }}
              value={auditFilter}
              aria-label="Filter by audit tag"
              onChange={(e) => setAuditFilter(e.target.value as AuditFilter)}
            >
              <option value="all">All Audit Tags</option>
              <option value="remove">Remove ({auditSummary.removeCount})</option>
              <option value="review">Review ({auditSummary.reviewCount})</option>
              <option value="okay">Okay ({auditSummary.okayCount})</option>
              <option value="untagged">Untagged</option>
            </select>

            <label className="checkbox-row" style={{ fontSize: '0.8125rem' }}>
              <input
                type="checkbox"
                checked={includeTransfers}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setIncludeTransfers(checked);
                  if (!checked && bucketFilter === 'transfer') {
                    setBucketFilter('all');
                  }
                }}
              />
              <span>Show Transfers</span>
            </label>

            {hasActiveFilters ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={resetFilters}>
                Reset Filters
              </button>
            ) : null}
          </div>
        </div>

        {categoriesFilter.length > 0 ||
        directionFilter ||
        reviewStateFilter ||
        pendingOnly ||
        recurringOnly ||
        importBatchIdFilter ||
        targetTxId ? (
          <div className="tx-active-chips" aria-label="Active deep filters">
            {categoriesFilter.length > 0 ? (
              <button
                type="button"
                className="tx-filter-chip"
                onClick={() => setCategoriesFilter([])}
                title="Clear multi-category filter"
              >
                <span>Categories: {categoriesFilter.join(', ')}</span>
                <X size={12} />
              </button>
            ) : null}
            {directionFilter ? (
              <button
                type="button"
                className="tx-filter-chip"
                onClick={() => setDirectionFilter('')}
              >
                <span>{directionFilter === 'inflow' ? 'Inflows only' : 'Outflows only'}</span>
                <X size={12} />
              </button>
            ) : null}
            {reviewStateFilter ? (
              <button
                type="button"
                className="tx-filter-chip"
                onClick={() => setReviewStateFilter('')}
              >
                <span>
                  Review: {reviewStateFilter === 'pending' ? 'Needs review' : 'Reviewed'}
                </span>
                <X size={12} />
              </button>
            ) : null}
            {pendingOnly ? (
              <button
                type="button"
                className="tx-filter-chip"
                onClick={() => setPendingOnly(false)}
              >
                <span>Bank Pending</span>
                <X size={12} />
              </button>
            ) : null}
            {recurringOnly ? (
              <button
                type="button"
                className="tx-filter-chip"
                onClick={() => setRecurringOnly(false)}
              >
                <span>Recurring only</span>
                <X size={12} />
              </button>
            ) : null}
            {importBatchIdFilter ? (
              <button
                type="button"
                className="tx-filter-chip"
                onClick={() => setImportBatchIdFilter('')}
              >
                <span>
                  {(() => {
                    const shortBatch =
                      importBatchIdFilter.length > 10
                        ? importBatchIdFilter.slice(-6)
                        : importBatchIdFilter;
                    const rowCount = totalCount > 0 ? totalCount : transactions.length;
                    return !loading && rowCount > 0
                      ? `Import Batch #${shortBatch} · ${rowCount} ${rowCount === 1 ? 'row' : 'rows'}`
                      : `Import Batch #${shortBatch}`;
                  })()}
                </span>
                <X size={12} />
              </button>
            ) : null}
            {targetTxId ? (
              <button
                type="button"
                className="tx-filter-chip"
                onClick={() => {
                  setTargetTxId('');
                  setHighlightedTxId(null);
                }}
              >
                <span>Pinned transaction</span>
                <X size={12} />
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {auditSummary.removeCount > 0 || auditSummary.reviewCount > 0 ? (
        <div className="tx-audit-banner" role="region" aria-label="Next-month audit summary">
          <div className="tx-audit-banner-metrics">
            <span className="micro-label">Next-Month Cut Audit</span>
            {auditSummary.removeCount > 0 ? (
              <button
                type="button"
                className="tx-audit-chip is-remove"
                onClick={() =>
                  setAuditFilter((prev) => (prev === 'remove' ? 'all' : 'remove'))
                }
              >
                <span>Remove:</span>
                <MoneyText amount={auditSummary.removeCad} />
                <span>({auditSummary.removeCount})</span>
              </button>
            ) : null}
            {auditSummary.reviewCount > 0 ? (
              <button
                type="button"
                className="tx-audit-chip is-review"
                onClick={() =>
                  setAuditFilter((prev) => (prev === 'review' ? 'all' : 'review'))
                }
              >
                <span>Review:</span>
                <MoneyText amount={auditSummary.reviewCad} />
                <span>({auditSummary.reviewCount})</span>
              </button>
            ) : null}
            {auditSummary.okayCount > 0 ? (
              <button
                type="button"
                className="tx-audit-chip is-okay"
                onClick={() =>
                  setAuditFilter((prev) => (prev === 'okay' ? 'all' : 'okay'))
                }
              >
                <span>Okay:</span>
                <MoneyText amount={auditSummary.okayCad} />
                <span>({auditSummary.okayCount})</span>
              </button>
            ) : null}
          </div>
          <div className="tx-audit-banner-actions">
            {auditSummary.removeCad > 0 ? (
              <span style={{ fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                Cutting all <strong>Remove</strong> items saves{' '}
                <strong className="text-positive">
                  <MoneyText amount={auditSummary.removeCad} />
                </strong>{' '}
                in this period.
              </span>
            ) : null}
            <Link
              to={buildBudgetHref({
                month: activeMonth,
                tab: 'categories',
                excludeAudit: auditSummary.removeCount > 0 ? 'remove' : 'review',
              })}
              className="btn btn-secondary btn-sm"
            >
              Simulate in Budget →
            </Link>
            {auditSummary.removeCad > 0 ? (
              <Link
                to={buildPlannerHref({ extraSavings: Math.round(auditSummary.removeCad) })}
                className="btn btn-secondary btn-sm"
              >
                Model in Planner →
              </Link>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="card">
          <div className="card-body row-between row-wrap">
            <span className="text-negative">{error}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void loadTransactions(true)}
            >
              Retry
            </button>
          </div>
        </div>
      ) : null}

      {/* Ledger Table Card */}
      <section
        className="card tx-ledger-card"
        aria-label="Transactions ledger"
        ref={listRef}
        tabIndex={-1}
      >
        {/* Bulk Categorize Header Bar */}
        {selectedIds.size > 0 ? (
          <form className="tx-bulk-bar" onSubmit={(e) => void handleBulkCategorize(e)}>
            <div className="row-sm">
              <strong className="tabular-nums" style={{ fontSize: '0.875rem' }}>
                {selectedIds.size} selected
              </strong>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </button>
            </div>

            <div className="tx-bulk-controls">
              <input
                type="text"
                list="tx-bulk-categories"
                className="input input-sm"
                style={{ width: 170 }}
                placeholder="Category"
                value={bulkCategory}
                aria-label="Bulk category"
                onChange={(e) => {
                  const val = e.target.value;
                  setBulkCategory(val);
                  const mapped = categoryBucketMap.get(val.toLowerCase());
                  if (mapped) {
                    setBulkBucket(mapped);
                    setBulkIsTransfer(mapped === 'transfer');
                  }
                }}
              />
              <datalist id="tx-bulk-categories">
                {knownCategories.map((cat) => (
                  <option key={cat} value={cat} />
                ))}
              </datalist>

              <select
                className="select select-sm"
                style={{ width: 130 }}
                value={bulkBucket}
                aria-label="Bulk bucket"
                onChange={(e) => {
                  const b = e.target.value as TransactionBucket;
                  setBulkBucket(b);
                  setBulkIsTransfer(b === 'transfer');
                }}
              >
                <option value="needs">Needs</option>
                <option value="wants">Wants</option>
                <option value="savings">Savings</option>
                <option value="income">Income</option>
                <option value="transfer">Transfer</option>
              </select>

              <label className="checkbox-row" style={{ fontSize: '0.8125rem' }}>
                <input
                  type="checkbox"
                  checked={bulkIsTransfer}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setBulkIsTransfer(checked);
                    if (checked) {
                      setBulkBucket('transfer');
                    } else if (bulkBucket === 'transfer') {
                      setBulkBucket('wants');
                    }
                  }}
                />
                <span>Transfer</span>
              </label>

              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={savingBulk}
              >
                {savingBulk ? 'Applying…' : 'Bulk Categorize'}
              </button>

              <div className="tx-audit-filter-wrap">
                <select
                  className="select select-sm"
                  style={{ width: 120 }}
                  value={bulkAuditTag}
                  aria-label="Bulk audit tag"
                  onChange={(e) =>
                    setBulkAuditTag(e.target.value as TransactionAuditTag | '')
                  }
                >
                  <option value="remove">Remove</option>
                  <option value="review">Review</option>
                  <option value="okay">Okay</option>
                  <option value="">Clear tag</option>
                </select>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={savingBulk}
                  onClick={() => void handleBulkAuditTag()}
                >
                  Set Audit Tag
                </button>
              </div>
            </div>
          </form>
        ) : null}

        {loading && transactions.length === 0 ? (
          <div className="card-body stack-sm">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="skeleton-block" style={{ height: 38, width: '100%' }} />
            ))}
          </div>
        ) : transactions.length === 0 ? (
          <EmptyState
            icon={<ArrowLeftRight size={20} />}
            title={
              accounts.length === 0
                ? 'No accounts or transactions in this workspace yet'
                : 'No transactions match these filters'
            }
            description={
              accounts.length === 0
                ? 'Add an account or import a National Bank CSV/OFX statement from Accounts & Sync, then record or sync transactions.'
                : 'Try broadening your date range, enabling Show Transfers, or clearing the search query.'
            }
            action={
              accounts.length === 0 ? (
                <Link
                  to={buildAccountsHref({ tab: 'accounts', add: true })}
                  className="btn btn-primary btn-sm"
                >
                  <Plus size={14} />
                  <span>Add Account</span>
                </Link>
              ) : hasActiveFilters ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={resetFilters}>
                  Clear All Filters
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={openCreateTxModal}
                >
                  <Plus size={14} />
                  <span>Add First Transaction</span>
                </button>
              )
            }
            secondaryAction={
              accounts.length === 0 ? (
                <Link
                  to={buildAccountsHref({ tab: 'import' })}
                  className="btn btn-secondary btn-sm"
                >
                  <Upload size={14} />
                  <span>Import Statement</span>
                </Link>
              ) : hasActiveFilters ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={openCreateTxModal}
                >
                  <Plus size={14} />
                  <span>Add Transaction</span>
                </button>
              ) : (
                <Link
                  to={buildAccountsHref({ tab: 'import' })}
                  className="btn btn-secondary btn-sm"
                >
                  <Upload size={14} />
                  <span>Import Statement</span>
                </Link>
              )
            }
          />
        ) : (
          <>
          <div className="table-wrap desktop-only-table">
            <table className="data-table tx-table">
              <thead>
                <tr>
                  <th className="tx-checkbox-col">
                    <input
                      ref={selectAllCheckboxRef}
                      type="checkbox"
                      className="tx-checkbox"
                      checked={allOnPageSelected}
                      onChange={toggleSelectAllOnPage}
                      aria-label="Select all transactions on page"
                    />
                  </th>
                  <th>Date</th>
                  <th>Merchant &amp; Description</th>
                  <th>Account</th>
                  <th>Category</th>
                  <th>
                    <span className="title-with-info">
                      <span>Bucket</span>
                      <InfoTooltip
                        ariaLabel="Explain transaction buckets"
                        title="Transaction Buckets"
                        items={BUCKET_TOOLTIP_ITEMS}
                        align="center"
                      />
                    </span>
                  </th>
                  <th>
                    <span className="title-with-info">
                      <span>Audit</span>
                      <InfoTooltip
                        ariaLabel="Explain audit tags"
                        title="Audit Tags"
                        items={AUDIT_TOOLTIP_ITEMS}
                        align="center"
                      />
                    </span>
                  </th>
                  <th>
                    <span className="title-with-info">
                      <span>Transfer</span>
                      <InfoTooltip
                        ariaLabel="Explain transfer types"
                        title="Transfer Types"
                        items={TRANSFER_TOOLTIP_ITEMS}
                        align="right"
                      />
                    </span>
                  </th>
                  <th className="num">Amount</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((tx) => {
                  const account = accountsById[tx.accountId];
                  const accountLabel = account ? account.name : (tx.accountName ?? 'Unknown account');
                  const isSelected = selectedIds.has(tx.id);
                  const isHighlighted = highlightedTxId === tx.id;
                  const isBatchFlashed = Boolean(
                    importBatchFlash && importBatchIdFilter && tx.importBatchId === importBatchIdFilter,
                  );
                  const isBusy = updatingRowIds.has(tx.id);
                  const catOptions = knownCategories.includes(tx.category)
                    ? knownCategories
                    : [tx.category, ...knownCategories];
                  const rowClassName = [
                    isSelected ? 'tx-row-selected' : '',
                    isHighlighted ? 'tx-row-highlighted highlight-flash' : '',
                    !isHighlighted && isBatchFlashed ? 'highlight-flash' : '',
                    focusedTxId === tx.id ? 'tx-row-focused' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  const display = txDisplayName(tx);
                  const original = txOriginalText(tx);

                  return (
                    <tr
                      key={tx.id}
                      data-tx-id={tx.id}
                      className={rowClassName || undefined}
                      onClick={(e) => {
                        setFocusedTxId(tx.id);
                        const el = e.target as HTMLElement | null;
                        if (el && !el.closest('input, select, textarea, button, a')) {
                          listRef.current?.focus({ preventScroll: true });
                        }
                      }}
                    >
                      <td className="tx-checkbox-col">
                        <input
                          type="checkbox"
                          className="tx-checkbox"
                          checked={isSelected}
                          onChange={() => toggleRowSelection(tx.id)}
                          aria-label={`Select ${tx.merchant || tx.description}`}
                        />
                      </td>

                      <td className="tabular-nums" style={{ whiteSpace: 'nowrap' }}>
                        <div className="stack-xs">
                          <span>{formatDate(tx.date, 'medium')}</span>
                          {tx.pending ? (
                            <button
                              type="button"
                              className={`tx-mini-pill is-warning${pendingOnly ? ' is-active' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setPendingOnly((v) => !v);
                              }}
                              title={
                                pendingOnly
                                  ? 'Clear pending filter'
                                  : 'Filter ledger to pending transactions'
                              }
                            >
                              Pending
                            </button>
                          ) : null}
                        </div>
                      </td>

                      <td>
                        <div className="tx-merchant-cell">
                          <div className="tx-merchant-title-row">
                            <button
                              type="button"
                              className="tx-merchant-btn"
                              title={`Filter ledger by "${display}"${original && original !== display ? ` (${original})` : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (debouncedSearch.toLowerCase() === display.toLowerCase()) {
                                  setSearchInput('');
                                  setDebouncedSearch('');
                                } else {
                                  setSearchInput(display);
                                  setDebouncedSearch(display);
                                }
                              }}
                            >
                              {display}
                            </button>
                            {isHighlighted && tx.transferPairId ? (
                              <span className="tx-matched-pill">Matched</span>
                            ) : null}
                            {tx.isRecurring ? (
                              <span className="tx-badge-with-jump">
                                <StatusBadge
                                  tone={recurringOnly ? 'positive' : 'benchmark'}
                                  label="Recurring"
                                  className="tx-compact-badge"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setRecurringOnly((v) => !v);
                                  }}
                                  title={
                                    recurringOnly
                                      ? 'Clear recurring filter'
                                      : 'Filter to recurring transactions'
                                  }
                                />
                                <Link
                                  to={buildBudgetHref({ tab: 'bills' })}
                                  className="inline-jump-link"
                                  onClick={(e) => e.stopPropagation()}
                                  title="Manage recurring bills in Budget"
                                  aria-label="Manage recurring bills in Budget"
                                >
                                  <ArrowUpRight size={11} />
                                </Link>
                              </span>
                            ) : null}
                            {tx.isPossibleDuplicate ? (
                              <button
                                type="button"
                                className="tx-dup-pill"
                                title="Possible duplicate — click to review"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDupsOpen(true);
                                }}
                              >
                                <Copy size={10} />
                                <span>Possible duplicate</span>
                              </button>
                            ) : null}
                          </div>
                          {tx.description && tx.description !== tx.merchant ? (
                            <span className="tx-merchant-desc" title={tx.description}>
                              {tx.description}
                            </span>
                          ) : null}
                          {tx.notes ? <span className="tx-merchant-notes">{tx.notes}</span> : null}
                        </div>
                      </td>

                      <td>
                        <span className="tx-badge-with-jump">
                          <StatusBadge
                            tone={accountFilter === tx.accountId ? 'positive' : 'neutral'}
                            label={accountLabel}
                            onClick={(e) => {
                              e.stopPropagation();
                              setAccountFilter((prev) =>
                                prev === tx.accountId ? '' : tx.accountId,
                              );
                            }}
                            title={
                              accountFilter === tx.accountId
                                ? 'Clear account filter'
                                : `Filter ledger by ${accountLabel}`
                            }
                          />
                          <Link
                            to={getAccountDestinationHref(account, tx.accountId)}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            title={`Open ${accountLabel}`}
                            aria-label={`Open ${accountLabel}`}
                          >
                            <ArrowUpRight size={11} />
                          </Link>
                        </span>
                      </td>

                      <td>
                        <div className="tx-inline-cat-wrap">
                          <select
                            className="select select-sm tx-inline-cat-select"
                            value={tx.category}
                            disabled={isBusy}
                            aria-label={`Category for ${tx.merchant || tx.description}`}
                            onChange={(e) => void handleInlineCategoryChange(tx, e.target.value)}
                          >
                            {catOptions.map((cat) => (
                              <option key={cat} value={cat}>
                                {formatCategoryOptionLabel(cat)}
                              </option>
                            ))}
                          </select>
                          <Link
                            to={buildBudgetHref({
                              tab: 'categories',
                              category: tx.category,
                              month: tx.date.slice(0, 7),
                            })}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            title={`Open "${tx.category}" in Budget`}
                            aria-label={`Open ${tx.category} in Budget`}
                          >
                            <ArrowUpRight size={11} />
                          </Link>
                        </div>
                      </td>

                      <td>
                        <span className="tx-badge-with-jump">
                          <StatusBadge
                            tone={getBucketTone(tx.bucket)}
                            label={getBucketLabel(tx.bucket)}
                            onClick={(e) => {
                              e.stopPropagation();
                              setBucketFilter((prev) => {
                                const next = prev === tx.bucket ? 'all' : tx.bucket;
                                if (next === 'transfer') setIncludeTransfers(true);
                                return next;
                              });
                            }}
                            title={
                              bucketFilter === tx.bucket
                                ? 'Clear bucket filter'
                                : `Filter ledger by ${getBucketLabel(tx.bucket)}`
                            }
                          />
                          {tx.bucket === 'needs' ||
                          tx.bucket === 'wants' ||
                          tx.bucket === 'savings' ? (
                            <Link
                              to={buildBudgetHref({
                                tab: 'categories',
                                bucket: tx.bucket,
                                month: tx.date.slice(0, 7),
                              })}
                              className="inline-jump-link"
                              onClick={(e) => e.stopPropagation()}
                              title={`Open ${getBucketLabel(tx.bucket)} in Budget`}
                              aria-label={`Open ${getBucketLabel(tx.bucket)} in Budget`}
                            >
                              <ArrowUpRight size={11} />
                            </Link>
                          ) : tx.bucket === 'income' ? (
                            <Link
                              to={buildBudgetHref({
                                tab: 'salary',
                                month: tx.date.slice(0, 7),
                              })}
                              className="inline-jump-link"
                              onClick={(e) => e.stopPropagation()}
                              title="Open Salary Studio in Budget"
                              aria-label="Open Salary Studio in Budget"
                            >
                              <ArrowUpRight size={11} />
                            </Link>
                          ) : null}
                        </span>
                      </td>

                      <td>
                        <select
                          className={`tx-audit-select ${getAuditTagClass(tx.auditTag)}`}
                          value={tx.auditTag ?? ''}
                          disabled={isBusy}
                          aria-label={`Audit tag for ${tx.merchant || tx.description}`}
                          onChange={(e) => {
                            const val = e.target.value;
                            void handleInlineAuditTagChange(
                              tx,
                              val === '' ? null : (val as TransactionAuditTag),
                            );
                          }}
                        >
                          <option value="">—</option>
                          <option value="remove">Remove</option>
                          <option value="review">Review</option>
                          <option value="okay">Okay</option>
                        </select>
                      </td>

                      <td>
                        <button
                          type="button"
                          className={`tx-transfer-pill ${tx.isTransfer ? 'is-transfer' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!tx.transferPairId) {
                              void handleToggleTransfer(tx);
                              return;
                            }
                            if (pairMenu?.tx.id === tx.id) {
                              closePairMenu();
                              return;
                            }
                            const rect = e.currentTarget.getBoundingClientRect();
                            const menuWidth = 212;
                            const menuHeight = 86;
                            const left = Math.max(
                              12,
                              Math.min(rect.left, window.innerWidth - menuWidth - 12),
                            );
                            const spaceBelow = window.innerHeight - rect.bottom - 12;
                            const top =
                              spaceBelow >= menuHeight
                                ? rect.bottom + 6
                                : Math.max(12, rect.top - menuHeight - 6);
                            openPairMenu({ tx, top, left });
                          }}
                          disabled={isBusy}
                          aria-pressed={tx.isTransfer}
                          aria-haspopup={tx.transferPairId ? 'menu' : undefined}
                          aria-expanded={
                            tx.transferPairId ? pairMenu?.tx.id === tx.id : undefined
                          }
                          title={
                            tx.transferPairId
                              ? 'Paired internal transfer — click to view paired leg or unmark'
                              : tx.isTransfer
                                ? 'Marked as transfer: click to unmark'
                                : 'Click to mark as internal transfer'
                          }
                        >
                          <ArrowLeftRight size={12} />
                          <span>
                            {tx.isTransfer
                              ? tx.transferPairId
                                ? 'Paired'
                                : 'Transfer'
                              : 'Standard'}
                          </span>
                        </button>
                      </td>

                      <td className="num">
                        <div className="tx-amount-cell">
                          <MoneyText
                            amount={tx.amount}
                            currency={tx.currency}
                            signed
                            colorize={!tx.isTransfer}
                            className={tx.isTransfer ? 'text-secondary' : ''}
                          />
                          {tx.currency !== 'CAD' ? (
                            <Link
                              to={buildSettingsHref({ section: 'fx' })}
                              className="tx-amount-cad-note tx-amount-cad-link"
                              onClick={(e) => e.stopPropagation()}
                              title="Adjust USD/CAD exchange rate in Settings"
                            >
                              ≈ <MoneyText amount={tx.amountCad} currency="CAD" signed /> CAD
                            </Link>
                          ) : null}
                        </div>
                      </td>

                      <td className="text-right">
                        <div className="row-sm" style={{ justifyContent: 'flex-end', gap: 4 }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            onClick={() => openSplitTxModal(tx)}
                            aria-label={`Split ${tx.merchant || tx.description}`}
                            title="Split transaction"
                          >
                            <Split size={14} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            onClick={() => openEditTxModal(tx)}
                            aria-label={`Edit ${tx.merchant || tx.description}`}
                            title="Edit transaction"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm text-negative"
                            onClick={() => setDeleteTxTarget(tx)}
                            aria-label={`Delete ${tx.merchant || tx.description}`}
                            title="Delete transaction"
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

          <div className="mobile-card-list">
            {transactions.map((tx) => {
              const account = accountsById[tx.accountId];
              const accountLabel = account ? account.name : (tx.accountName ?? 'Unknown account');
              const isSelected = selectedIds.has(tx.id);
              const isHighlighted = highlightedTxId === tx.id;
              const isBatchFlashed = Boolean(
                importBatchFlash && importBatchIdFilter && tx.importBatchId === importBatchIdFilter,
              );
              const isBusy = updatingRowIds.has(tx.id);
              const catOptions = knownCategories.includes(tx.category)
                ? knownCategories
                : [tx.category, ...knownCategories];
              const display = txDisplayName(tx);
              const original = txOriginalText(tx);

              return (
                <div
                  key={tx.id}
                  data-tx-id={tx.id}
                  className={`mobile-list-row ${isSelected ? 'tx-row-selected' : ''} ${isHighlighted ? 'tx-row-highlighted highlight-flash' : ''} ${!isHighlighted && isBatchFlashed ? 'highlight-flash' : ''} ${focusedTxId === tx.id ? 'tx-row-focused' : ''}`}
                  onClick={(e) => {
                    setFocusedTxId(tx.id);
                    const el = e.target as HTMLElement | null;
                    if (el && !el.closest('input, select, textarea, button, a')) {
                      listRef.current?.focus({ preventScroll: true });
                    }
                  }}
                >
                  <div className="mobile-list-top">
                    <div className="row-sm" style={{ alignItems: 'flex-start', flex: 1, minWidth: 0 }}>
                      <input
                        type="checkbox"
                        className="tx-checkbox"
                        style={{ marginTop: 3 }}
                        checked={isSelected}
                        onChange={() => toggleRowSelection(tx.id)}
                        aria-label={`Select ${tx.merchant || tx.description}`}
                      />
                      <div className="mobile-list-main">
                        <div className="mobile-list-title tx-merchant-title-row" title={original}>
                          <button
                            type="button"
                            className="tx-merchant-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (debouncedSearch.toLowerCase() === display.toLowerCase()) {
                                setSearchInput('');
                                setDebouncedSearch('');
                              } else {
                                setSearchInput(display);
                                setDebouncedSearch(display);
                              }
                            }}
                          >
                            {display}
                          </button>
                          {isHighlighted && tx.transferPairId ? (
                            <span className="tx-matched-pill">Matched</span>
                          ) : null}
                          {tx.isRecurring ? (
                            <span className="tx-badge-with-jump">
                              <StatusBadge
                                tone={recurringOnly ? 'positive' : 'benchmark'}
                                label="Recurring"
                                className="tx-compact-badge"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRecurringOnly((v) => !v);
                                }}
                              />
                              <Link
                                to={buildBudgetHref({ tab: 'bills' })}
                                className="inline-jump-link"
                                onClick={(e) => e.stopPropagation()}
                                title="Manage recurring bills in Budget"
                                aria-label="Manage recurring bills in Budget"
                              >
                                <ArrowUpRight size={11} />
                              </Link>
                            </span>
                          ) : null}
                          {tx.isPossibleDuplicate ? (
                            <button
                              type="button"
                              className="tx-dup-pill"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDupsOpen(true);
                              }}
                            >
                              <Copy size={10} />
                              <span>Possible duplicate</span>
                            </button>
                          ) : null}
                        </div>
                        <div className="mobile-list-subtitle tx-mobile-sub-row">
                          <span>{formatDate(tx.date, 'medium')}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tx-badge-with-jump">
                            <StatusBadge
                              tone={accountFilter === tx.accountId ? 'positive' : 'neutral'}
                              label={accountLabel}
                              className="tx-compact-badge"
                              onClick={(e) => {
                                e.stopPropagation();
                                setAccountFilter((prev) =>
                                  prev === tx.accountId ? '' : tx.accountId,
                                );
                              }}
                            />
                            <Link
                              to={getAccountDestinationHref(account, tx.accountId)}
                              className="inline-jump-link"
                              onClick={(e) => e.stopPropagation()}
                              title={`Open ${accountLabel}`}
                              aria-label={`Open ${accountLabel}`}
                            >
                              <ArrowUpRight size={11} />
                            </Link>
                          </span>
                          {tx.pending ? (
                            <button
                              type="button"
                              className={`tx-mini-pill is-warning${pendingOnly ? ' is-active' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setPendingOnly((v) => !v);
                              }}
                            >
                              Pending
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="mobile-list-amount">
                      <div style={{ fontWeight: 600 }}>
                        <MoneyText
                          amount={tx.amount}
                          currency={tx.currency}
                          signed
                          colorize={!tx.isTransfer}
                          className={tx.isTransfer ? 'text-secondary' : ''}
                        />
                      </div>
                      {tx.currency !== 'CAD' ? (
                        <Link
                          to={buildSettingsHref({ section: 'fx' })}
                          className="tx-amount-cad-note tx-amount-cad-link"
                          onClick={(e) => e.stopPropagation()}
                          title="Adjust USD/CAD exchange rate in Settings"
                        >
                          ≈ <MoneyText amount={tx.amountCad} currency="CAD" signed />
                        </Link>
                      ) : null}
                    </div>
                  </div>

                  <div className="mobile-list-bottom">
                    <div className="mobile-list-meta">
                      <div className="tx-inline-cat-wrap">
                        <select
                          className="select select-sm tx-inline-cat-select"
                          value={tx.category}
                          disabled={isBusy}
                          aria-label={`Category for ${tx.merchant || tx.description}`}
                          onChange={(e) => void handleInlineCategoryChange(tx, e.target.value)}
                        >
                          {catOptions.map((cat) => (
                            <option key={cat} value={cat}>
                              {formatCategoryOptionLabel(cat)}
                            </option>
                          ))}
                        </select>
                        <Link
                          to={buildBudgetHref({
                            tab: 'categories',
                            category: tx.category,
                            month: tx.date.slice(0, 7),
                          })}
                          className="inline-jump-link"
                          onClick={(e) => e.stopPropagation()}
                          title={`Open "${tx.category}" in Budget`}
                          aria-label={`Open ${tx.category} in Budget`}
                        >
                          <ArrowUpRight size={11} />
                        </Link>
                      </div>
                      <span className="tx-badge-with-jump">
                        <StatusBadge
                          tone={getBucketTone(tx.bucket)}
                          label={getBucketLabel(tx.bucket)}
                          onClick={(e) => {
                            e.stopPropagation();
                            setBucketFilter((prev) => {
                              const next = prev === tx.bucket ? 'all' : tx.bucket;
                              if (next === 'transfer') setIncludeTransfers(true);
                              return next;
                            });
                          }}
                        />
                        {tx.bucket === 'needs' ||
                        tx.bucket === 'wants' ||
                        tx.bucket === 'savings' ? (
                          <Link
                            to={buildBudgetHref({
                              tab: 'categories',
                              bucket: tx.bucket,
                              month: tx.date.slice(0, 7),
                            })}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            title={`Open ${getBucketLabel(tx.bucket)} in Budget`}
                            aria-label={`Open ${getBucketLabel(tx.bucket)} in Budget`}
                          >
                            <ArrowUpRight size={11} />
                          </Link>
                        ) : tx.bucket === 'income' ? (
                          <Link
                            to={buildBudgetHref({
                              tab: 'salary',
                              month: tx.date.slice(0, 7),
                            })}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            title="Open Salary Studio in Budget"
                            aria-label="Open Salary Studio in Budget"
                          >
                            <ArrowUpRight size={11} />
                          </Link>
                        ) : null}
                      </span>
                      <select
                        className={`tx-audit-select ${getAuditTagClass(tx.auditTag)}`}
                        value={tx.auditTag ?? ''}
                        disabled={isBusy}
                        aria-label={`Audit tag for ${tx.merchant || tx.description}`}
                        onChange={(e) => {
                          const val = e.target.value;
                          void handleInlineAuditTagChange(
                            tx,
                            val === '' ? null : (val as TransactionAuditTag),
                          );
                        }}
                      >
                        <option value="">Audit</option>
                        <option value="remove">Remove</option>
                        <option value="review">Review</option>
                        <option value="okay">Okay</option>
                      </select>
                      <button
                        type="button"
                        className={`tx-transfer-pill ${tx.isTransfer ? 'is-transfer' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!tx.transferPairId) {
                            void handleToggleTransfer(tx);
                            return;
                          }
                          if (pairMenu?.tx.id === tx.id) {
                            closePairMenu();
                            return;
                          }
                          const rect = e.currentTarget.getBoundingClientRect();
                          const menuWidth = 212;
                          const menuHeight = 86;
                          const left = Math.max(
                            12,
                            Math.min(rect.left, window.innerWidth - menuWidth - 12),
                          );
                          const spaceBelow = window.innerHeight - rect.bottom - 12;
                          const top =
                            spaceBelow >= menuHeight
                              ? rect.bottom + 6
                              : Math.max(12, rect.top - menuHeight - 6);
                          openPairMenu({ tx, top, left });
                        }}
                        disabled={isBusy}
                        aria-pressed={tx.isTransfer}
                        aria-haspopup={tx.transferPairId ? 'menu' : undefined}
                        aria-expanded={
                          tx.transferPairId ? pairMenu?.tx.id === tx.id : undefined
                        }
                        title={
                          tx.transferPairId
                            ? 'Paired internal transfer — click to view paired leg or unmark'
                            : tx.isTransfer
                              ? 'Marked as transfer: click to unmark'
                              : 'Click to mark as internal transfer'
                        }
                      >
                        <ArrowLeftRight size={12} />
                        <span>
                          {tx.isTransfer
                            ? tx.transferPairId
                              ? 'Paired'
                              : 'Transfer'
                            : 'Standard'}
                        </span>
                      </button>
                    </div>
                    <div className="mobile-list-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => openSplitTxModal(tx)}
                        aria-label={`Split ${tx.merchant || tx.description}`}
                      >
                        <Split size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => openEditTxModal(tx)}
                        aria-label={`Edit ${tx.merchant || tx.description}`}
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm text-negative"
                        onClick={() => setDeleteTxTarget(tx)}
                        aria-label={`Delete ${tx.merchant || tx.description}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          </>
        )}

        {/* Endless Scroll Footer */}
        {totalCount > 0 ? (
          <div className="tx-pagination-bar" ref={loadMoreRef}>
            <span className="tx-pagination-info tabular-nums">
              Showing <strong>{startRow}</strong>–<strong>{endRow}</strong> of{' '}
              <strong>{formatNumber(totalCount, 0)}</strong>
            </span>

            <div className="row-sm">
              {loadingMore ? (
                <span className="tx-pagination-info">Loading more transactions…</span>
              ) : hasMore ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void loadMoreTransactions()}
                >
                  Load more ({formatNumber(totalCount - transactions.length, 0)} remaining)
                </button>
              ) : (
                <span className="tx-pagination-info text-muted">All transactions loaded</span>
              )}
            </div>
          </div>
        ) : null}
      </section>

      {/* Add / Edit Transaction Modal */}
      <Modal
        open={txModal.open}
        onClose={() => setTxModal((prev) => ({ ...prev, open: false }))}
        title={txModal.editingId ? 'Edit Transaction' : 'Add Transaction'}
        subtitle="Record an expense, income deposit, or internal account transfer."
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setTxModal((prev) => ({ ...prev, open: false }))}
              disabled={savingTx}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="transaction-modal-form"
              className="btn btn-primary"
              disabled={savingTx || accounts.length === 0}
            >
              {savingTx
                ? 'Saving…'
                : txModal.editingId
                  ? 'Save Changes'
                  : 'Add Transaction'}
            </button>
          </>
        }
      >
        {accounts.length === 0 ? (
          <EmptyState
            compact
            title="No accounts available"
            description="Create an account or import a statement in Accounts & Sync first before recording manual transactions."
            action={
              <Link
                to={buildAccountsHref({ tab: 'accounts', add: true })}
                className="btn btn-primary btn-sm"
                onClick={() => setTxModal((prev) => ({ ...prev, open: false }))}
              >
                <Plus size={14} />
                <span>Add Account</span>
              </Link>
            }
            secondaryAction={
              <Link
                to={buildAccountsHref({ tab: 'import' })}
                className="btn btn-secondary btn-sm"
                onClick={() => setTxModal((prev) => ({ ...prev, open: false }))}
              >
                <Upload size={14} />
                <span>Import Statement</span>
              </Link>
            }
          />
        ) : (
          <form
            id="transaction-modal-form"
            className="stack-md"
            onSubmit={(e) => void handleSaveTransaction(e)}
          >
            <div className="grid-2">
              <div className="field">
                <label htmlFor="tx-modal-account" className="field-label">
                  Account
                </label>
                <select
                  id="tx-modal-account"
                  className="select"
                  value={txModal.accountId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const acc = accountsById[nextId];
                    setTxModal({
                      ...txModal,
                      accountId: nextId,
                      currency: acc?.currency ?? txModal.currency,
                    });
                  }}
                  required
                >
                  {accounts
                    .filter((acc) => !acc.isHidden || acc.id === txModal.accountId)
                    .map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({acc.currency}){acc.isHidden ? ' (Hidden)' : ''}
                      </option>
                    ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="tx-modal-date" className="field-label">
                  Date
                </label>
                <input
                  id="tx-modal-date"
                  type="date"
                  className="input tabular-nums"
                  value={txModal.date}
                  onChange={(e) => setTxModal({ ...txModal, date: e.target.value })}
                  required
                />
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <span className="field-label">Direction</span>
                <SegmentedControl<'expense' | 'income'>
                  ariaLabel="Transaction direction"
                  value={txModal.direction}
                  onChange={(dir) =>
                    setTxModal({
                      ...txModal,
                      direction: dir,
                      bucket:
                        txModal.isTransfer
                          ? 'transfer'
                          : dir === 'income'
                            ? 'income'
                            : txModal.bucket === 'income'
                              ? 'wants'
                              : txModal.bucket,
                    })
                  }
                  options={[
                    {
                      value: 'expense',
                      label: txModal.isTransfer ? 'Outflow (-)' : 'Expense (-)',
                    },
                    {
                      value: 'income',
                      label: txModal.isTransfer ? 'Inflow (+)' : 'Income (+)',
                    },
                  ]}
                />
              </div>

              <div className="field">
                <label htmlFor="tx-modal-amount" className="field-label">
                  Amount ({txModal.currency})
                </label>
                <div className="input-group">
                  <span className="input-group-addon">
                    {txModal.direction === 'expense' ? '-$' : '+$'}
                  </span>
                  <input
                    id="tx-modal-amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    className="input tabular-nums"
                    placeholder="0.00"
                    value={txModal.amountAbs}
                    onChange={(e) => setTxModal({ ...txModal, amountAbs: e.target.value })}
                    required
                  />
                  <select
                    className="select"
                    style={{ width: 84, borderRadius: '0 var(--radius-sm) var(--radius-sm) 0' }}
                    value={txModal.currency}
                    aria-label="Currency"
                    onChange={(e) =>
                      setTxModal({ ...txModal, currency: e.target.value as Currency })
                    }
                  >
                    <option value="CAD">CAD</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="tx-modal-merchant" className="field-label">
                  Merchant
                </label>
                <input
                  id="tx-modal-merchant"
                  type="text"
                  className="input"
                  placeholder="e.g., IGA, Hydro-Québec, Tim Hortons"
                  value={txModal.merchant}
                  onChange={(e) => setTxModal({ ...txModal, merchant: e.target.value })}
                />
              </div>

              <div className="field">
                <label htmlFor="tx-modal-description" className="field-label">
                  Statement Description
                </label>
                <input
                  id="tx-modal-description"
                  type="text"
                  className="input"
                  placeholder="e.g., IGA EXTRA MARCHE RACHEL"
                  value={txModal.description}
                  onChange={(e) => setTxModal({ ...txModal, description: e.target.value })}
                />
              </div>
            </div>

            {editingTx ? (
              <div className="field">
                <span className="field-label">Original bank text</span>
                <div className="tx-original-text" aria-label="Original bank text (read-only)">
                  {txOriginalText(editingTx)}
                </div>
              </div>
            ) : null}

            <div className="grid-2">
              <div className="field">
                <label htmlFor="tx-modal-category" className="field-label">
                  Category
                </label>
                <input
                  id="tx-modal-category"
                  type="text"
                  list="tx-modal-categories"
                  className="input"
                  value={txModal.category}
                  onChange={(e) => {
                    const val = e.target.value;
                    const mapped = categoryBucketMap.get(val.toLowerCase());
                    setTxModal({
                      ...txModal,
                      category: val,
                      bucket: mapped ?? txModal.bucket,
                      isTransfer:
                        mapped === 'transfer'
                          ? true
                          : mapped === 'savings'
                            ? txModal.isTransfer
                            : mapped
                              ? false
                              : txModal.isTransfer,
                    });
                  }}
                />
                <datalist id="tx-modal-categories">
                  {knownCategories.map((cat) => (
                    <option key={cat} value={cat} />
                  ))}
                </datalist>
              </div>

              <div className="field">
                <label htmlFor="tx-modal-bucket" className="field-label">
                  Bucket
                </label>
                <select
                  id="tx-modal-bucket"
                  className="select"
                  value={txModal.isTransfer ? 'transfer' : txModal.bucket}
                  onChange={(e) => {
                    const b = e.target.value as TransactionBucket;
                    setTxModal({
                      ...txModal,
                      bucket: b,
                      isTransfer: b === 'transfer',
                    });
                  }}
                >
                  <option value="needs">Needs</option>
                  <option value="wants">Wants</option>
                  <option value="savings">Savings</option>
                  <option value="income">Income</option>
                  <option value="transfer">Transfer</option>
                </select>
              </div>
            </div>

            <div className="field">
              <label htmlFor="tx-modal-audit-tag" className="field-label">
                Audit Tag (Next-Month Review)
              </label>
              <select
                id="tx-modal-audit-tag"
                className="select"
                value={txModal.auditTag ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  setTxModal({
                    ...txModal,
                    auditTag: val === '' ? null : (val as TransactionAuditTag),
                  });
                }}
              >
                <option value="">Untagged</option>
                <option value="remove">Remove (stop / cut next month)</option>
                <option value="review">Review (check if needed)</option>
                <option value="okay">Okay (keep)</option>
              </select>
            </div>

            <div className="row row-wrap">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={txModal.isTransfer}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setTxModal({
                      ...txModal,
                      isTransfer: checked,
                      bucket: checked
                        ? txModal.bucket === 'savings'
                          ? 'savings'
                          : 'transfer'
                        : txModal.bucket === 'savings'
                          ? 'savings'
                          : txModal.direction === 'income'
                            ? 'income'
                            : 'wants',
                    });
                  }}
                />
                <span>Internal Transfer (exclude from spending/income totals)</span>
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={txModal.isRecurring}
                  onChange={(e) => setTxModal({ ...txModal, isRecurring: e.target.checked })}
                />
                <span>Recurring</span>
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={txModal.pending}
                  onChange={(e) => setTxModal({ ...txModal, pending: e.target.checked })}
                />
                <span>Pending</span>
              </label>
            </div>

            <div className="field">
              <label htmlFor="tx-modal-notes" className="field-label">
                Notes (optional)
              </label>
              <textarea
                id="tx-modal-notes"
                className="textarea"
                placeholder="Optional memo or split details…"
                value={txModal.notes}
                onChange={(e) => setTxModal({ ...txModal, notes: e.target.value })}
              />
            </div>
          </form>
        )}
      </Modal>

      {/* Delete Transaction Confirmation Modal */}
      <Modal
        open={deleteTxTarget !== null}
        onClose={() => setDeleteTxTarget(null)}
        title="Delete Transaction"
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setDeleteTxTarget(null)}
              disabled={deletingTx}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleConfirmDeleteTx()}
              disabled={deletingTx}
            >
              {deletingTx ? 'Deleting…' : 'Delete Transaction'}
            </button>
          </>
        }
      >
        {deleteTxTarget ? (
          <div className="stack-sm">
            <p className="text-secondary">
              Permanently remove{' '}
              <strong>{deleteTxTarget.merchant || deleteTxTarget.description}</strong> (
              <MoneyText
                amount={deleteTxTarget.amount}
                currency={deleteTxTarget.currency}
                signed
              />
              ) on {formatDate(deleteTxTarget.date, 'medium')}?
            </p>
            {deleteTxTarget.transferPairId ? (
              <p className="field-hint">
                Note: This entry is paired with an internal transfer leg; deleting it will unlink the pair.
              </p>
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* Auto-Categorization Rules Slide-Over Panel */}
      {rulesOpen ? (
        <div
          className="tx-drawer-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setRulesOpen(false);
            }
          }}
        >
          <aside
            className="tx-drawer-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rules-drawer-title"
          >
            <div className="tx-drawer-header">
              <div>
                <h2 id="rules-drawer-title" className="modal-title">
                  Auto-Categorization Rules
                </h2>
                <p className="modal-subtitle">
                  Automatically classify imported or existing transactions by merchant/description pattern and detect transfer pairs.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setRulesOpen(false)}
                aria-label="Close rules panel"
              >
                <X size={18} />
              </button>
            </div>

            <div className="tx-drawer-body">
              <div className="subtle-panel row-between row-wrap">
                <div className="stack-xs">
                  <strong style={{ fontSize: '0.875rem' }}>
                    {rules.filter((r) => r.enabled).length} active rule
                    {rules.filter((r) => r.enabled).length === 1 ? '' : 's'}
                    {rules.some((r) => !r.enabled) ? ` (${rules.length} total)` : ''}
                  </strong>
                  <span className="text-secondary" style={{ fontSize: '0.8125rem' }}>
                    Runs rules in priority order and links matching internal transfers across accounts.
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void handleApplyRulesNow()}
                  disabled={applyingRules}
                >
                  <Sparkles size={14} />
                  <span>{applyingRules ? 'Applying…' : 'Apply Rules Now'}</span>
                </button>
              </div>

              {/* Add Rule Form */}
              <form
                className="card"
                style={{ padding: '16px 18px' }}
                onSubmit={(e) => void handleCreateRule(e)}
              >
                <div className="stack-md">
                  <div className="row-between">
                    <h3 className="section-heading" style={{ fontSize: '1rem' }}>
                      Add Categorization Rule
                    </h3>
                  </div>

                  <div className="tx-rule-form-grid">
                    <div className="field">
                      <label htmlFor="rule-pattern" className="field-label">
                        Match Pattern
                      </label>
                      <input
                        id="rule-pattern"
                        type="text"
                        className="input input-sm font-mono"
                        placeholder="e.g., COSTCO or ^HYDRO"
                        value={ruleForm.pattern}
                        onChange={(e) => setRuleForm({ ...ruleForm, pattern: e.target.value })}
                        required
                      />
                    </div>

                    <div className="field">
                      <label htmlFor="rule-match-type" className="field-label">
                        Match Type
                      </label>
                      <select
                        id="rule-match-type"
                        className="select select-sm"
                        value={ruleForm.matchType}
                        onChange={(e) =>
                          setRuleForm({
                            ...ruleForm,
                            matchType: e.target.value as CategorizationRule['matchType'],
                          })
                        }
                      >
                        <option value="contains">Contains</option>
                        <option value="starts_with">Starts with</option>
                        <option value="regex">Regex</option>
                      </select>
                    </div>

                    <div className="field">
                      <label htmlFor="rule-category" className="field-label">
                        Category
                      </label>
                      <SearchableSelect
                        id="rule-category"
                        value={ruleForm.category}
                        options={knownCategories}
                        optionMeta={categoryOptionMeta}
                        placeholder="Select category…"
                        searchPlaceholder="Search categories…"
                        ariaLabel="Rule category"
                        onChange={(val) => {
                          const mapped = categoryBucketMap.get(val.toLowerCase());
                          setRuleForm({
                            ...ruleForm,
                            category: val,
                            bucket: mapped ?? ruleForm.bucket,
                            isTransfer:
                              mapped === 'transfer'
                                ? true
                                : mapped === 'savings'
                                  ? ruleForm.isTransfer
                                  : mapped
                                    ? false
                                    : ruleForm.isTransfer,
                          });
                        }}
                      />
                    </div>
                  </div>

                  <div className="tx-rule-form-grid">
                    <div className="field">
                      <label htmlFor="rule-merchant" className="field-label">
                        Merchant Override (optional)
                      </label>
                      <input
                        id="rule-merchant"
                        type="text"
                        className="input input-sm"
                        placeholder="Clean merchant name"
                        value={ruleForm.merchantOverride}
                        onChange={(e) =>
                          setRuleForm({ ...ruleForm, merchantOverride: e.target.value })
                        }
                      />
                    </div>

                    <div className="field">
                      <label htmlFor="rule-bucket" className="field-label">
                        Bucket
                      </label>
                      <select
                        id="rule-bucket"
                        className="select select-sm"
                        value={ruleForm.isTransfer ? 'transfer' : ruleForm.bucket}
                        onChange={(e) => {
                          const b = e.target.value as TransactionBucket;
                          setRuleForm({
                            ...ruleForm,
                            bucket: b,
                            isTransfer: b === 'transfer',
                          });
                        }}
                      >
                        <option value="needs">Needs</option>
                        <option value="wants">Wants</option>
                        <option value="savings">Savings</option>
                        <option value="income">Income</option>
                        <option value="transfer">Transfer</option>
                      </select>
                    </div>

                    <div className="field">
                      <label htmlFor="rule-priority" className="field-label">
                        Priority (lower runs first)
                      </label>
                      <input
                        id="rule-priority"
                        type="number"
                        min="0"
                        max="1000"
                        className="input input-sm tabular-nums"
                        value={ruleForm.priority}
                        onChange={(e) => setRuleForm({ ...ruleForm, priority: e.target.value })}
                      />
                    </div>
                  </div>

                  <div className="row-between row-wrap">
                    <label className="checkbox-row" style={{ fontSize: '0.8125rem' }}>
                      <input
                        type="checkbox"
                        checked={ruleForm.isTransfer}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setRuleForm({
                            ...ruleForm,
                            isTransfer: checked,
                            bucket: checked
                              ? ruleForm.bucket === 'savings'
                                ? 'savings'
                                : 'transfer'
                              : ruleForm.bucket === 'transfer'
                                ? 'wants'
                                : ruleForm.bucket,
                          });
                        }}
                      />
                      <span>Mark matched rows as internal transfer</span>
                    </label>

                    <button type="submit" className="btn btn-secondary btn-sm" disabled={savingRule}>
                      <Plus size={14} />
                      <span>{savingRule ? 'Adding…' : 'Add Rule'}</span>
                    </button>
                  </div>
                </div>
              </form>

              {/* Rules List */}
              <div className="card">
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Pattern</th>
                        <th>Match</th>
                        <th>Category / Bucket</th>
                        <th>Merchant Override</th>
                        <th className="text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rules.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="text-muted text-center">
                            No rules configured yet.
                          </td>
                        </tr>
                      ) : (
                        rules.map((rule) => (
                          <tr
                            key={rule.id}
                            className={!rule.enabled ? 'tx-rule-row-disabled' : undefined}
                          >
                            <td>
                              <button
                                type="button"
                                className="tx-rule-filter-btn font-mono"
                                onClick={() => {
                                  const term =
                                    rule.matchType === 'regex'
                                      ? rule.merchantOverride?.trim() ||
                                        rule.pattern.replace(/^\^|\$$/g, '')
                                      : rule.pattern;
                                  setSearchInput(term);
                                  setDebouncedSearch(term);
                                  if (rule.isTransfer || rule.bucket === 'transfer') {
                                    setIncludeTransfers(true);
                                  }
                                  setRulesOpen(false);
                                }}
                                title={`Filter ledger matching "${rule.pattern}"`}
                              >
                                {rule.pattern}
                              </button>
                            </td>
                            <td>
                              <StatusBadge tone="neutral" label={rule.matchType} />
                            </td>
                            <td>
                              <div className="row-sm row-wrap">
                                <button
                                  type="button"
                                  className="tx-rule-cat-btn"
                                  onClick={() => {
                                    setCategoryFilter(rule.category);
                                    setCategoriesFilter([]);
                                    if (rule.isTransfer || rule.bucket === 'transfer') {
                                      setIncludeTransfers(true);
                                    }
                                    setRulesOpen(false);
                                  }}
                                  title={`Filter ledger to "${rule.category}"`}
                                >
                                  {rule.category}
                                </button>
                                <StatusBadge
                                  tone={getBucketTone(rule.bucket)}
                                  label={getBucketLabel(rule.bucket)}
                                  onClick={() => {
                                    setBucketFilter(rule.bucket);
                                    if (rule.bucket === 'transfer') setIncludeTransfers(true);
                                    setRulesOpen(false);
                                  }}
                                  title={`Filter ledger to ${getBucketLabel(rule.bucket)}`}
                                />
                                {rule.isTransfer ? (
                                  <StatusBadge tone="benchmark" label="Transfer" />
                                ) : null}
                              </div>
                            </td>
                            <td className="text-secondary" style={{ fontSize: '0.8125rem' }}>
                              {rule.merchantOverride || '—'}
                            </td>
                            <td className="text-right">
                              <div className="row-sm" style={{ justifyContent: 'flex-end', gap: 6 }}>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={rule.enabled}
                                  className={`tx-rule-toggle ${rule.enabled ? 'is-enabled' : 'is-paused'}`}
                                  disabled={togglingRuleId === rule.id}
                                  onClick={() => void handleToggleRule(rule)}
                                  title={
                                    rule.enabled
                                      ? 'Rule enabled — click to pause'
                                      : 'Rule paused — click to enable'
                                  }
                                >
                                  {togglingRuleId === rule.id
                                    ? '…'
                                    : rule.enabled
                                      ? 'Active'
                                      : 'Paused'}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm text-negative"
                                  onClick={() => void handleDeleteRule(rule)}
                                  disabled={deletingRuleId === rule.id}
                                  aria-label={`Delete rule ${rule.pattern}`}
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </aside>
        </div>
      ) : null}

      {/* Per-profile Categories Manager Modal */}
      <Modal
        open={categoriesOpen}
        onClose={() => {
          setCategoriesOpen(false);
          resetCategoryForm();
        }}
        title="My Categories"
        subtitle="Personal to your profile — categories you add, edit, or delete only appear in your account."
        size="md"
        footer={
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setCategoriesOpen(false);
              resetCategoryForm();
            }}
          >
            Done
          </button>
        }
      >
        <div className="stack-md">
          <form className="tx-cat-form" onSubmit={(e) => void handleSaveCategory(e)}>
            <div className="tx-cat-form-header">
              <span className="tx-cat-form-title">
                {catEditingId ? 'Edit Category' : 'Add New Category'}
              </span>
              {catEditingId ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={resetCategoryForm}
                >
                  Cancel edit
                </button>
              ) : null}
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="tx-cat-name" className="field-label">
                  Category Name
                </label>
                <input
                  id="tx-cat-name"
                  type="text"
                  className="input input-sm"
                  placeholder="e.g., Travel, Pets, Side Hustle"
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  required
                />
              </div>

              <div className="field">
                <label htmlFor="tx-cat-bucket" className="field-label">
                  Kind / Bucket
                </label>
                <select
                  id="tx-cat-bucket"
                  className="select select-sm"
                  value={catBucket}
                  onChange={(e) => setCatBucket(e.target.value as TransactionBucket)}
                >
                  <option value="needs">Needs ({budgetSplit.needs}%)</option>
                  <option value="wants">Wants ({budgetSplit.wants}%)</option>
                  <option value="savings">Savings ({budgetSplit.savings}%)</option>
                  <option value="income">Income</option>
                  <option value="transfer">Transfer</option>
                </select>
              </div>
            </div>

            <div className="grid-2">
              {catBucket === 'needs' || catBucket === 'wants' || catBucket === 'savings' ? (
                <div className="field">
                  <label htmlFor="tx-cat-limit" className="field-label">
                    Monthly Budget Limit (CAD, optional)
                  </label>
                  <div className="input-group">
                    <span className="input-group-addon">$</span>
                    <input
                      id="tx-cat-limit"
                      type="number"
                      step="10"
                      min="0"
                      className="input input-sm tabular-nums"
                      value={catMonthlyLimit}
                      onChange={(e) => setCatMonthlyLimit(e.target.value)}
                    />
                  </div>
                </div>
              ) : (
                <div className="field">
                  <span className="field-label">Budget Limit</span>
                  <span className="text-muted" style={{ fontSize: 'var(--text-sm)', paddingTop: 6 }}>
                    Not counted in {budgetSplit.needs}/{budgetSplit.wants}/{budgetSplit.savings} spending bars
                  </span>
                </div>
              )}

              <div className="field">
                <span className="field-label">Color</span>
                <div className="tx-cat-swatches">
                  {CATEGORY_SWATCHES.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      className={`tx-cat-swatch${catColor === swatch ? ' is-selected' : ''}`}
                      style={{ backgroundColor: swatch }}
                      onClick={() => setCatColor(swatch)}
                      aria-label={`Select color ${swatch}`}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="row-sm" style={{ justifyContent: 'flex-end' }}>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={savingCategory}
              >
                <Plus size={14} />
                <span>
                  {savingCategory
                    ? 'Saving…'
                    : catEditingId
                      ? 'Save Changes'
                      : 'Add Category'}
                </span>
              </button>
            </div>
          </form>

          <div className="tx-cat-filter-scroll">
            <SegmentedControl<BucketFilter>
              size="sm"
              ariaLabel="Filter your categories by kind"
              value={catFilter}
              onChange={setCatFilter}
              options={[
                { value: 'all', label: `All (${budgetCategories.length})` },
                { value: 'needs', label: 'Needs' },
                { value: 'wants', label: 'Wants' },
                { value: 'savings', label: 'Savings' },
                { value: 'income', label: 'Income' },
                { value: 'transfer', label: 'Transfer' },
              ]}
            />
          </div>

          <div className="tx-cat-list">
            {filteredManagedCategories.length === 0 ? (
              <div className="text-muted text-center" style={{ padding: '20px 12px', fontSize: 'var(--text-sm)' }}>
                No categories in this view yet. Add one above to customize your profile.
              </div>
            ) : (
              filteredManagedCategories.map((cat) => (
                <div key={cat.id} className="tx-cat-row">
                  <div className="tx-cat-row-main">
                    <span
                      className="tx-cat-dot"
                      style={{ backgroundColor: cat.color || CATEGORY_SWATCHES[0] }}
                    />
                    <button
                      type="button"
                      className="tx-cat-name-btn"
                      onClick={() => {
                        setCategoryFilter(cat.name);
                        setCategoriesFilter([]);
                        if (cat.bucket === 'transfer') setIncludeTransfers(true);
                        setCategoriesOpen(false);
                        resetCategoryForm();
                      }}
                      title={`Filter ledger by "${cat.name}"`}
                    >
                      {cat.name}
                    </button>
                    <StatusBadge
                      tone={getBucketTone(cat.bucket)}
                      label={getBucketLabel(cat.bucket)}
                      onClick={() => {
                        setBucketFilter(cat.bucket);
                        if (cat.bucket === 'transfer') setIncludeTransfers(true);
                        setCategoriesOpen(false);
                        resetCategoryForm();
                      }}
                      title={`Filter ledger by ${getBucketLabel(cat.bucket)}`}
                    />
                  </div>
                  {cat.monthlyLimit > 0 ? (
                    <Link
                      to={buildBudgetHref({
                        tab: 'categories',
                        category: cat.name,
                        month: activeMonth,
                      })}
                      className="tx-cat-limit tx-cat-limit-link tabular-nums"
                      onClick={() => {
                        setCategoriesOpen(false);
                        resetCategoryForm();
                      }}
                      title={`View "${cat.name}" monthly limit in Budget`}
                    >
                      <span>${cat.monthlyLimit.toFixed(0)}/mo</span>
                      <ArrowUpRight size={11} aria-hidden="true" />
                    </Link>
                  ) : (
                    <Link
                      to={buildBudgetHref({
                        tab: 'categories',
                        category: cat.name,
                        month: activeMonth,
                      })}
                      className="inline-jump-link"
                      onClick={() => {
                        setCategoriesOpen(false);
                        resetCategoryForm();
                      }}
                      title={`Open "${cat.name}" in Budget`}
                    >
                      <span>Budget</span>
                      <ArrowUpRight size={11} />
                    </Link>
                  )}
                  <div className="tx-cat-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm"
                      onClick={() => openEditCategory(cat)}
                      aria-label={`Edit category ${cat.name}`}
                      title="Edit category"
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm text-negative"
                      onClick={() => void handleDeleteCategory(cat)}
                      disabled={deletingCategoryId === cat.id}
                      aria-label={`Delete category ${cat.name}`}
                      title="Delete category"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>

      <Modal
        open={splitTxTarget !== null}
        onClose={() => {
          if (!savingSplit) {
            setSplitTxTarget(null);
            setSplitLines([]);
          }
        }}
        title="Split Transaction"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={savingSplit}
              onClick={() => {
                setSplitTxTarget(null);
                setSplitLines([]);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={savingSplit || !splitSummary.isValid}
              onClick={() => void handleConfirmSplitTx()}
            >
              {savingSplit ? 'Splitting…' : `Save Split (${splitLines.length})`}
            </button>
          </>
        }
      >
        <div className="stack-sm">
          {splitTxTarget ? (
            <p className="text-secondary" style={{ fontSize: 'var(--text-sm)', margin: 0 }}>
              <strong>{splitTxTarget.merchant || splitTxTarget.description}</strong> ·{' '}
              <span className="tabular-nums">
                {splitTxTarget.currency} {Math.abs(splitTxTarget.amount).toFixed(2)}
              </span>
            </p>
          ) : null}
          {splitLines.map((line, idx) => (
            <div
              key={idx}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(88px, 110px) 1fr 110px auto',
                gap: 8,
                alignItems: 'center',
              }}
            >
              <input
                type="number"
                min="0.01"
                step="0.01"
                className="input input-sm tabular-nums"
                aria-label={`Split line ${idx + 1} amount`}
                placeholder="Amount"
                value={line.amount}
                onChange={(e) => {
                  const val = e.target.value;
                  setSplitLines((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, amount: val } : item)),
                  );
                }}
              />
              <select
                className="select select-sm"
                aria-label={`Split line ${idx + 1} category`}
                value={line.category}
                onChange={(e) => {
                  const cat = e.target.value;
                  const mappedBucket = categoryBucketMap.get(cat.toLowerCase());
                  setSplitLines((prev) =>
                    prev.map((item, i) =>
                      i === idx
                        ? { ...item, category: cat, bucket: mappedBucket ?? item.bucket }
                        : item,
                    ),
                  );
                }}
              >
                {Array.from(new Set([line.category, ...knownCategories]))
                  .filter(Boolean)
                  .sort((a, b) => a.localeCompare(b))
                  .map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
              </select>
              <select
                className="select select-sm"
                aria-label={`Split line ${idx + 1} bucket`}
                value={line.bucket}
                onChange={(e) => {
                  const bucket = e.target.value as TransactionBucket;
                  setSplitLines((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, bucket } : item)),
                  );
                }}
              >
                <option value="needs">Needs</option>
                <option value="wants">Wants</option>
                <option value="savings">Savings</option>
                <option value="income">Income</option>
                <option value="transfer">Transfer</option>
              </select>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm text-negative"
                disabled={splitLines.length <= 2}
                aria-label={`Remove split line ${idx + 1}`}
                title="Remove split line"
                onClick={() =>
                  setSplitLines((prev) => prev.filter((_, i) => i !== idx))
                }
              >
                <Trash2 size={13} />
              </button>
              <input
                type="text"
                className="input input-sm"
                style={{ gridColumn: '1 / -1' }}
                placeholder="Optional note for this line"
                aria-label={`Split line ${idx + 1} note`}
                value={line.notes}
                onChange={(e) => {
                  const notes = e.target.value;
                  setSplitLines((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, notes } : item)),
                  );
                }}
              />
            </div>
          ))}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              paddingTop: 6,
              borderTop: '1px solid var(--border-hairline)',
            }}
          >
            <div className="row-sm row-wrap split-quick-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={splitSummary.remaining <= 0.001}
                title="Add the unallocated amount to the last line"
                onClick={() => {
                  const rem = Math.max(0, splitSummary.remaining);
                  setSplitLines((prev) =>
                    prev.map((item, i) =>
                      i === prev.length - 1
                        ? {
                            ...item,
                            amount: (Math.round(((Number(item.amount) || 0) + rem) * 100) / 100).toFixed(2),
                          }
                        : item,
                    ),
                  );
                }}
              >
                <span>Fill remaining</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                title="Split the total evenly across two lines"
                onClick={() => {
                  const total = splitSummary.targetAbs;
                  const half = Math.round((total / 2) * 100) / 100;
                  const rest = Math.round((total - half) * 100) / 100;
                  setSplitLines((prev) => [
                    { ...prev[0], amount: half.toFixed(2) },
                    {
                      ...(prev[1] ?? { category: prev[0].category, bucket: prev[0].bucket, notes: '' }),
                      amount: rest.toFixed(2),
                    },
                  ]);
                }}
              >
                <span>50/50</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const rem = Math.max(0, splitSummary.remaining);
                  setSplitLines((prev) => [
                    ...prev,
                    {
                      amount: rem > 0 ? rem.toFixed(2) : '',
                      category: splitTxTarget?.category ?? 'Other',
                      bucket: splitTxTarget?.bucket ?? 'wants',
                      notes: '',
                    },
                  ]);
                }}
              >
                <Plus size={13} />
                <span>Add another row</span>
              </button>
            </div>

            <span
              className={`tabular-nums ${
                Math.abs(splitSummary.remaining) <= 0.01 ? 'text-positive' : 'text-negative'
              }`}
              style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              {Math.abs(splitSummary.remaining) <= 0.01
                ? `Balanced (${splitSummary.allocated.toFixed(2)})`
                : `Remaining to allocate: ${splitSummary.remaining.toFixed(2)}`}
            </span>
          </div>
        </div>
      </Modal>

      {/* Needs review card (hidden while a nested edit/split modal is open) */}
      <Modal
        open={reviewOpen && !otherModalOpen}
        onClose={() => setReviewOpen(false)}
        title="Needs review"
        subtitle="Confirm or fix the category, one transaction at a time."
        size="md"
      >
        <ReviewCardBody
          item={reviewCurrent}
          pendingCount={pendingCount}
          selection={activeReviewSelection}
          onSelectChip={selectReviewChip}
          onManualCategory={selectReviewManual}
          categoryOptions={knownCategories}
          categoryOptionMeta={categoryOptionMeta}
          accountName={reviewCurrent ? accountNameOf(reviewCurrent.transaction.accountId) : ''}
          accountHref={
            reviewCurrent
              ? getAccountDestinationHref(
                  accountsById[reviewCurrent.transaction.accountId],
                  reviewCurrent.transaction.accountId,
                )
              : undefined
          }
          busy={reviewBusy}
          onAccept={() => void acceptReviewSelection()}
          onSkip={reviewNext}
          onSplit={() => reviewCurrent && openSplitTxModal(reviewCurrent.transaction)}
          onEdit={() => reviewCurrent && openEditTxModal(reviewCurrent.transaction)}
          onMarkTransfer={() => void handleMarkReviewTransfer()}
          onFilterMerchant={(merchant) => {
            setReviewOpen(false);
            setSearchInput(merchant);
            setDebouncedSearch(merchant);
            setFromDate('');
            setToDate('');
            setIncludeTransfers(true);
          }}
          onFilterAccount={(accId) => {
            setReviewOpen(false);
            setAccountFilter(accId);
            setFromDate('');
            setToDate('');
            setIncludeTransfers(true);
          }}
          onFilterPending={() => {
            setReviewOpen(false);
            setPendingOnly(true);
            setFromDate('');
            setToDate('');
          }}
          onClose={() => setReviewOpen(false)}
          onToggleShortcuts={() => setShortcutsOpen((v) => !v)}
        />
      </Modal>

      {/* Possible duplicates */}
      <Modal
        open={dupsOpen && deleteTxTarget === null && !txModal.open}
        onClose={() => setDupsOpen(false)}
        title={`Possible duplicates (${dupPairs.length})`}
        subtitle="Same amount, account, and date window. Keep both or remove one."
        size="lg"
      >
        <DuplicatesList
          pairs={dupPairs}
          accountName={accountNameOf}
          busyPairId={dupBusyId}
          onKeepBoth={(pair) => void handleKeepBoth(pair)}
          onDelete={(tx) => setDeleteTxTarget(tx)}
          onEdit={(tx) => openEditTxModal(tx)}
          onFilterAccount={(accId) => {
            setDupsOpen(false);
            setAccountFilter(accId);
            setFromDate('');
            setToDate('');
            setIncludeTransfers(true);
          }}
          onClose={() => setDupsOpen(false)}
        />
      </Modal>

      {rulePrompt ? (
        <RulePromptBar
          prompt={rulePrompt}
          busy={rulePromptBusy}
          onCreate={() => void handleCreateRuleFromPrompt()}
          onDismiss={() => setRulePrompt(null)}
          onPreviewMatches={() => {
            const pat = rulePrompt.pattern;
            setSearchInput(pat);
            setDebouncedSearch(pat);
            setFromDate('');
            setToDate('');
            setIncludeTransfers(false);
            listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          onOpenRules={() => {
            setRuleForm((prev) => ({
              ...prev,
              pattern: rulePrompt.pattern,
              category: rulePrompt.category,
              bucket: rulePrompt.bucket,
              merchantOverride: rulePrompt.merchant,
              isTransfer: rulePrompt.bucket === 'transfer',
            }));
            setRulesOpen(true);
          }}
        />
      ) : null}

      {shortcutsOpen ? <ShortcutSheet onClose={() => setShortcutsOpen(false)} /> : null}

      {pairMenu && pairMenu.tx.transferPairId && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={pairMenuRef}
              className={`tx-transfer-popover${pairMenuClosing ? ' is-closing' : ''}`}
              role="menu"
              aria-label="Paired transfer actions"
              style={{ top: pairMenu.top, left: pairMenu.left }}
            >
              <Link
                to={buildTransactionHref({
                  id: pairMenu.tx.transferPairId,
                  date: pairMenu.tx.transferPairDate,
                  isTransfer: true,
                })}
                role="menuitem"
                className="tx-transfer-popover-item"
                onClick={(e) => {
                  const pairId = pairMenu.tx.transferPairId;
                  closePairMenu();
                  if (pairId && transactions.some((t) => t.id === pairId)) {
                    e.preventDefault();
                    jumpToTransactionRow(pairId);
                  }
                }}
              >
                <ArrowLeftRight size={13} />
                <span>View paired leg</span>
                {pairMenu.tx.transferPairAccountId &&
                accountsById[pairMenu.tx.transferPairAccountId] ? (
                  <span className="tx-transfer-popover-meta">
                    {accountsById[pairMenu.tx.transferPairAccountId].name}
                  </span>
                ) : null}
              </Link>
              <button
                type="button"
                role="menuitem"
                className="tx-transfer-popover-item is-danger"
                onClick={() => {
                  const target = pairMenu.tx;
                  closePairMenu();
                  void handleToggleTransfer(target);
                }}
              >
                <X size={13} />
                <span>Unmark transfer</span>
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export default TransactionsPage;
