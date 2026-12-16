import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Landmark,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unplug,
  Upload,
  X,
} from 'lucide-react';
import type {
  AutoSyncStatusResponse,
  CreateAccountRequest,
  CredentialsStatusResponse,
  DashboardAccountSummary,
  DashboardRegisteredRoomSummary,
  ImportConfirmResponse,
  PlaidLinkTokenResponse,
  SaveCredentialsRequest,
  UpdateAccountRequest,
  UpsertRegisteredRoomRequest,
} from '@shared/types/api';
import type {
  AccountClass,
  AccountSubtype,
  ConnectionItem,
  ConnectionStatus,
  Currency,
  DataSource,
  ImportPreviewResult,
  ImportRow,
  ImportSourceType,
  RegisteredAccountType,
  RegisteredYtdMode,
} from '@shared/types/finance';
import { ApiError, api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  EmptyState,
  InstitutionLinkButton,
  KpiCard,
  Modal,
  MoneyText,
  PageBackButton,
  SegmentedControl,
  StatusBadge,
  type SegmentedOption,
  type StatusTone,
} from '../components/ui';
import {
  formatCurrency,
  formatDate,
  formatPct,
  getBucketLabel,
  getSubtypeLabel,
} from '../utils/format';
import { resolveInstitutionLinks } from '../utils/institutions';
import {
  buildAccountsHref,
  buildBankingHref,
  buildInvestmentsHref,
  buildOverviewHref,
  buildPlannerHref,
  buildSettingsHref,
  buildStocksHref,
  buildTransactionHref,
  buildTransactionsHref,
} from '../utils/navigation';
import './AccountsPage.css';

type AccountsTab = 'accounts' | 'sync' | 'import';
type ImportSourceOption = 'auto' | ImportSourceType;
type GroupFilter = 'assets' | 'liabilities';

interface PlaidLinkHandler {
  open: () => void;
  destroy?: () => void;
}

interface PlaidWindowGlobal {
  Plaid?: {
    create: (opts: {
      token: string;
      onSuccess: (
        publicToken: string,
        metadata?: { institution?: { institution_id?: string; name?: string } },
      ) => void;
      onExit?: (err: { display_message?: string; error_message?: string } | null) => void;
    }) => PlaidLinkHandler;
  };
}

const ACCOUNT_CLASS_GROUPS: Array<{
  accountClass: AccountClass;
  title: string;
  subtitle: string;
  groupKind: GroupFilter;
}> = [
  {
    accountClass: 'banking',
    title: 'Banking',
    subtitle: 'Chequing and high-interest savings accounts',
    groupKind: 'assets',
  },
  {
    accountClass: 'credit',
    title: 'Credit Cards',
    subtitle: 'Revolving cards and credit lines',
    groupKind: 'liabilities',
  },
  {
    accountClass: 'investment',
    title: 'Investments & NBDB',
    subtitle: 'Registered and non-registered brokerage accounts',
    groupKind: 'assets',
  },
  {
    accountClass: 'liability',
    title: 'Loans & Liabilities',
    subtitle: 'Mortgages, auto loans, and term debt',
    groupKind: 'liabilities',
  },
  {
    accountClass: 'asset',
    title: 'Custom Assets',
    subtitle: 'Real estate and non-custodial assets',
    groupKind: 'assets',
  },
];

const DEFAULT_SUBTYPE_BY_CLASS: Record<AccountClass, AccountSubtype> = {
  banking: 'chequing',
  credit: 'credit_card',
  investment: 'tfsa',
  liability: 'loan',
  asset: 'property',
};

const SUBTYPES_BY_CLASS: Record<AccountClass, Array<{ value: AccountSubtype; label: string }>> = {
  banking: [
    { value: 'chequing', label: 'Chequing' },
    { value: 'savings', label: 'Savings / HISA' },
    { value: 'other', label: 'Other Banking' },
  ],
  credit: [
    { value: 'credit_card', label: 'Credit Card' },
    { value: 'loc', label: 'Line of Credit' },
    { value: 'other', label: 'Other Credit' },
  ],
  investment: [
    { value: 'tfsa', label: 'TFSA' },
    { value: 'rrsp', label: 'RRSP' },
    { value: 'fhsa', label: 'FHSA' },
    { value: 'non_reg', label: 'Non-Registered' },
    { value: 'resp', label: 'RESP' },
    { value: 'other', label: 'Other Investment' },
  ],
  liability: [
    { value: 'loan', label: 'Loan' },
    { value: 'mortgage', label: 'Mortgage' },
    { value: 'loc', label: 'Line of Credit' },
    { value: 'other', label: 'Other Liability' },
  ],
  asset: [
    { value: 'property', label: 'Property / Real Estate' },
    { value: 'other', label: 'Other Asset' },
  ],
};

const REGISTERED_TYPES: Array<{ type: RegisteredAccountType; title: string; subtitle: string }> = [
  { type: 'tfsa', title: 'TFSA', subtitle: 'Tax-Free Savings Account' },
  { type: 'rrsp', title: 'RRSP', subtitle: 'Registered Retirement Savings Plan' },
  { type: 'fhsa', title: 'FHSA', subtitle: 'First Home Savings Account' },
];

const SOURCE_LABELS: Record<DataSource, string> = {
  manual: 'Manual',
  plaid: 'Plaid',
  snaptrade: 'SnapTrade',
  import: 'Imported',
  seed: 'Demo Seed',
};

const YTD_MODE_OPTIONS: ReadonlyArray<SegmentedOption<RegisteredYtdMode>> = [
  { value: 'auto', label: 'Auto from activities' },
  { value: 'manual', label: 'Manual override' },
];

const VALID_ACCOUNT_CLASSES = new Set<AccountClass>([
  'banking',
  'credit',
  'investment',
  'liability',
  'asset',
]);

const VALID_IMPORT_SOURCES = new Set<ImportSourceType>([
  'nbc_csv',
  'nbc_ofx',
  'nbdb_csv',
  'generic_csv',
]);

function isValidAccountClass(raw: string | null): raw is AccountClass {
  return raw !== null && VALID_ACCOUNT_CLASSES.has(raw as AccountClass);
}

function isValidImportSource(raw: string | null): raw is ImportSourceType {
  return raw !== null && VALID_IMPORT_SOURCES.has(raw as ImportSourceType);
}

function isRegisteredRoomType(raw: string | null): raw is RegisteredAccountType {
  return raw === 'tfsa' || raw === 'rrsp' || raw === 'fhsa';
}

function connectionStatusMeta(status: ConnectionStatus): { tone: StatusTone; label: string } {
  switch (status) {
    case 'connected':
      return { tone: 'positive', label: 'Connected' };
    case 'needs_reauth':
      return { tone: 'warning', label: 'Needs 2FA Re-auth' };
    case 'error':
      return { tone: 'negative', label: 'Error' };
    case 'disconnected':
    default:
      return { tone: 'neutral', label: 'Disconnected' };
  }
}

function getAccountPrimaryHref(acc: DashboardAccountSummary): string {
  if (acc.accountClass === 'investment') {
    return buildInvestmentsHref({ accountId: acc.id });
  }
  return buildTransactionsHref({ accountId: acc.id });
}

async function readStatementFileText(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  // Quebec NBC/NBDB French CSV exports sometimes use Windows-1252 / Latin-1 encoding
  if (utf8Text.includes('\uFFFD')) {
    return new TextDecoder('windows-1252').decode(buffer);
  }
  return utf8Text;
}

function loadPlaidLinkScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if ((window as unknown as PlaidWindowGlobal).Plaid) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-meridian-plaid-link="true"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Plaid Link')), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
    script.async = true;
    script.dataset.meridianPlaidLink = 'true';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Could not load Plaid Link script from CDN'));
    document.head.appendChild(script);
  });
}

export function AccountsPage() {
  const { workspace, refreshKey, fxRate, fhsaEligible, bumpRefresh, notify } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const rawTab = searchParams.get('tab');
  const activeTab: AccountsTab =
    rawTab === 'sync' || rawTab === 'import' ? rawTab : 'accounts';

  const paramConnectionId = searchParams.get('connectionId')?.trim() || null;
  const focusedConnectionId = activeTab === 'sync' ? paramConnectionId : null;
  const accountConnectionFilter = activeTab === 'accounts' ? paramConnectionId : null;

  const rawClassParam = searchParams.get('class');
  const classFilter: AccountClass | null =
    activeTab === 'accounts' &&
    searchParams.get('add') !== '1' &&
    isValidAccountClass(rawClassParam)
      ? rawClassParam
      : null;

  const rawGroupParam = searchParams.get('group');
  const groupFilter: GroupFilter | null =
    activeTab === 'accounts' && (rawGroupParam === 'assets' || rawGroupParam === 'liabilities')
      ? rawGroupParam
      : null;

  const rawStatusParam = searchParams.get('status');
  const syncStatusFilter: ConnectionStatus | null =
    activeTab === 'sync' &&
    (rawStatusParam === 'connected' ||
      rawStatusParam === 'needs_reauth' ||
      rawStatusParam === 'error')
      ? rawStatusParam
      : null;

  const rawProviderParam = searchParams.get('provider');
  const syncProviderFilter: 'plaid' | 'snaptrade' | null =
    activeTab === 'sync' && (rawProviderParam === 'plaid' || rawProviderParam === 'snaptrade')
      ? rawProviderParam
      : null;

  const targetAccountId =
    activeTab === 'accounts' ? searchParams.get('accountId')?.trim() || null : null;
  const paramSection = searchParams.get('section')?.trim() || null;
  const paramRoom = searchParams.get('room')?.trim() || null;
  const targetRoomType: RegisteredAccountType | null = isRegisteredRoomType(paramRoom)
    ? paramRoom
    : null;
  const hasRoomsHash = location.hash === '#registered-rooms';

  const handleTabChange = useCallback(
    (nextTab: AccountsTab) => {
      const next = new URLSearchParams(searchParams);
      next.set('tab', nextTab);
      next.delete('add');
      next.delete('editAccountId');
      next.delete('editRoom');
      if (nextTab !== 'sync') {
        next.delete('status');
        next.delete('provider');
      }
      if (nextTab !== 'accounts') {
        next.delete('class');
        next.delete('group');
        next.delete('section');
        next.delete('room');
      }
      if (nextTab === 'accounts' && activeTab === 'sync') {
        next.delete('connectionId');
      }
      if (nextTab !== 'import') {
        next.delete('source');
        if (nextTab === 'sync') {
          next.delete('accountId');
        }
      }
      if (nextTab === 'import') {
        next.delete('connectionId');
      }
      setSearchParams(next, { replace: true });
    },
    [activeTab, searchParams, setSearchParams],
  );

  // Core Data State
  const [accounts, setAccounts] = useState<DashboardAccountSummary[]>([]);
  const [registeredRooms, setRegisteredRooms] = useState<DashboardRegisteredRoomSummary[]>([]);
  const [connections, setConnections] = useState<ConnectionItem[]>([]);
  const [credentials, setCredentials] = useState<CredentialsStatusResponse | null>(null);
  const [effectiveFx, setEffectiveFx] = useState<number>(fxRate);
  const [loading, setLoading] = useState(true);
  const [showHidden, setShowHidden] = useState<boolean>(
    () => searchParams.get('showHidden') === '1',
  );

  // Sync showHidden from URL param when explicitly provided
  const paramShowHidden = searchParams.get('showHidden') === '1';
  const lastAppliedShowHiddenRef = useRef(paramShowHidden);
  useEffect(() => {
    if (paramShowHidden !== lastAppliedShowHiddenRef.current) {
      lastAppliedShowHiddenRef.current = paramShowHidden;
      setShowHidden(paramShowHidden);
    }
  }, [paramShowHidden]);

  const toggleShowHidden = useCallback(
    (forced?: boolean) => {
      setShowHidden((prev) => {
        const nextVal = forced !== undefined ? forced : !prev;
        const next = new URLSearchParams(searchParams);
        if (nextVal) {
          next.set('showHidden', '1');
        } else {
          next.delete('showHidden');
        }
        lastAppliedShowHiddenRef.current = nextVal;
        setSearchParams(next, { replace: true });
        return nextVal;
      });
    },
    [searchParams, setSearchParams],
  );

  // Smooth-scroll & highlight flash helper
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

  // Account Add / Edit Modal
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<DashboardAccountSummary | null>(null);
  const [accountReturnToImport, setAccountReturnToImport] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [accInstitution, setAccInstitution] = useState('National Bank of Canada');
  const [accName, setAccName] = useState('');
  const [accMask, setAccMask] = useState('');
  const [accClass, setAccClass] = useState<AccountClass>('banking');
  const [accSubtype, setAccSubtype] = useState<AccountSubtype>('chequing');
  const [accCurrency, setAccCurrency] = useState<Currency>('CAD');
  const [accBalance, setAccBalance] = useState('');
  const [accCreditLimit, setAccCreditLimit] = useState('');
  const [accApr, setAccApr] = useState('');
  const [accMinPayment, setAccMinPayment] = useState('');
  const [accHidden, setAccHidden] = useState(false);

  // Delete Account Modal
  const [deleteTarget, setDeleteTarget] = useState<DashboardAccountSummary | null>(null);
  const [deletingAccount, setDeletingAccount] = useState(false);

  // Registered Room Edit Modal
  const [selectedTaxYear, setSelectedTaxYear] = useState<number>(2026);
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [savingRoom, setSavingRoom] = useState(false);
  const [roomType, setRoomType] = useState<RegisteredAccountType>('tfsa');
  const [roomTaxYear, setRoomTaxYear] = useState('2026');
  const [roomAnnualLimit, setRoomAnnualLimit] = useState('7000');
  const [roomCarryForward, setRoomCarryForward] = useState('0');
  const [roomYtdContributions, setRoomYtdContributions] = useState('0');
  const [roomYtdWithdrawals, setRoomYtdWithdrawals] = useState('0');
  const [roomYtdMode, setRoomYtdMode] = useState<RegisteredYtdMode>('auto');
  const [roomFallbackAutoYtd, setRoomFallbackAutoYtd] = useState(0);
  const [roomNotes, setRoomNotes] = useState('');

  // Live Sync Tab State
  const [plaidClientIdInput, setPlaidClientIdInput] = useState('');
  const [plaidSecretInput, setPlaidSecretInput] = useState('');
  const [plaidEnvInput, setPlaidEnvInput] = useState<'sandbox' | 'development' | 'production'>(
    'sandbox',
  );
  const [savingPlaidCreds, setSavingPlaidCreds] = useState(false);

  const [snapClientIdInput, setSnapClientIdInput] = useState('');
  const [snapConsumerKeyInput, setSnapConsumerKeyInput] = useState('');
  const [savingSnapCreds, setSavingSnapCreds] = useState(false);

  const [plaidTokenSession, setPlaidTokenSession] = useState<{
    token: PlaidLinkTokenResponse;
    connectionId?: string;
  } | null>(null);
  const [creatingPlaidToken, setCreatingPlaidToken] = useState<'connect' | 'update' | null>(null);
  const [launchingPlaidLink, setLaunchingPlaidLink] = useState(false);
  const [selectedUpdateConnId, setSelectedUpdateConnId] = useState('');
  const [publicTokenInput, setPublicTokenInput] = useState('');
  const [exchangeInstName, setExchangeInstName] = useState('National Bank of Canada');
  const [exchangeInstId, setExchangeInstId] = useState('ins_nbc_ca');
  const [exchangingToken, setExchangingToken] = useState(false);

  const [snapBrokerInput, setSnapBrokerInput] = useState('NATIONAL-BANK-DIRECT-BROKERAGE');
  const [snapPortalUrl, setSnapPortalUrl] = useState<string | null>(null);
  const [creatingSnapUrl, setCreatingSnapUrl] = useState(false);
  const [syncingConnId, setSyncingConnId] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<ConnectionItem | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [autoSyncStatus, setAutoSyncStatus] = useState<AutoSyncStatusResponse | null>(null);
  const [updatingAutoSync, setUpdatingAutoSync] = useState(false);
  const [runningAutoSync, setRunningAutoSync] = useState(false);

  // Statement Importer Tab State
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [importFileName, setImportFileName] = useState('');
  const [importContent, setImportContent] = useState('');
  const [importSource, setImportSource] = useState<ImportSourceOption>(() => {
    const src = searchParams.get('source');
    return isValidImportSource(src) ? src : 'auto';
  });
  const [importAccountId, setImportAccountId] = useState(
    () => searchParams.get('accountId')?.trim() || '',
  );
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewResult, setPreviewResult] = useState<ImportPreviewResult | null>(null);
  const [previewRows, setPreviewRows] = useState<ImportRow[]>([]);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [confirmingImport, setConfirmingImport] = useState(false);
  const [lastImportReceipt, setLastImportReceipt] = useState<ImportConfirmResponse | null>(null);

  const fetchSeqRef = useRef(0);
  const fetchAllData = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    try {
      const [acctRes, connRes, syncStatusRes] = await Promise.all([
        api.accounts.list(),
        api.connections.list(),
        api.connections.autoSyncStatus().catch(() => null),
      ]);
      if (seq !== fetchSeqRef.current) return;
      setAccounts(acctRes.accounts);
      setRegisteredRooms(acctRes.registeredRooms);
      setEffectiveFx(acctRes.fxRate);
      setConnections(connRes.connections);
      setCredentials(connRes.credentials);
      setPlaidEnvInput(connRes.credentials.plaidEnv);
      if (syncStatusRes) {
        setAutoSyncStatus(syncStatusRes);
      }
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      if (err instanceof ApiError && err.code === 'PIN_LOCKED') return;
      notify(err instanceof Error ? err.message : 'Unable to load accounts', 'error');
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [notify]);

  useEffect(() => {
    setLoading(true);
    void fetchAllData();
  }, [fetchAllData, refreshKey, workspace]);

  // Reset transient import/token state on workspace switch
  useEffect(() => {
    setPlaidTokenSession(null);
    setSnapPortalUrl(null);
    setPreviewResult(null);
    setPreviewRows([]);
    setLastImportReceipt(null);
  }, [workspace]);

  // Keep selectedUpdateConnId defaulted to first Plaid connection
  const plaidConnections = useMemo(
    () => connections.filter((c) => c.provider === 'plaid'),
    [connections],
  );

  useEffect(() => {
    if (plaidConnections.length === 0) {
      setSelectedUpdateConnId('');
      return;
    }
    if (focusedConnectionId && plaidConnections.some((c) => c.id === focusedConnectionId)) {
      if (selectedUpdateConnId !== focusedConnectionId) {
        setSelectedUpdateConnId(focusedConnectionId);
      }
      return;
    }
    if (!plaidConnections.some((c) => c.id === selectedUpdateConnId)) {
      const needsReauth = plaidConnections.find((c) => c.status === 'needs_reauth');
      setSelectedUpdateConnId((needsReauth ?? plaidConnections[0]).id);
    }
  }, [focusedConnectionId, plaidConnections, selectedUpdateConnId]);

  // Scroll & highlight focused connection row or provider card in tab=sync
  const lastSyncScrollRef = useRef<string>('');
  useEffect(() => {
    if (activeTab !== 'sync' || (!focusedConnectionId && !syncProviderFilter)) {
      lastSyncScrollRef.current = '';
      return;
    }
    if (loading) return;
    if (focusedConnectionId && connections.some((c) => c.id === focusedConnectionId)) {
      const key = `${workspace}:conn:${focusedConnectionId}`;
      if (lastSyncScrollRef.current === key) return;
      const rowEl = document.getElementById(`sync-conn-${focusedConnectionId}`);
      if (rowEl) {
        lastSyncScrollRef.current = key;
        triggerFlash(rowEl, 'center');
      }
      return;
    }
    if (syncProviderFilter) {
      const key = `${workspace}:provider:${syncProviderFilter}`;
      if (lastSyncScrollRef.current === key) return;
      const cardEl = document.getElementById(
        syncProviderFilter === 'plaid' ? 'sync-plaid-card' : 'sync-snaptrade-card',
      );
      if (cardEl) {
        lastSyncScrollRef.current = key;
        triggerFlash(cardEl, 'start');
      }
    }
  }, [
    activeTab,
    connections,
    focusedConnectionId,
    loading,
    syncProviderFilter,
    triggerFlash,
    workspace,
  ]);

  // Sync ?source= and ?accountId= for tab=import
  const paramImportSource = activeTab === 'import' ? searchParams.get('source') : null;
  const lastAppliedSourceRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeTab !== 'import') {
      lastAppliedSourceRef.current = null;
      return;
    }
    if (paramImportSource !== lastAppliedSourceRef.current) {
      lastAppliedSourceRef.current = paramImportSource;
      if (isValidImportSource(paramImportSource)) {
        setImportSource(paramImportSource);
      }
    }
  }, [activeTab, paramImportSource]);

  const paramImportAccountId = activeTab === 'import' ? searchParams.get('accountId')?.trim() || null : null;
  const lastAppliedImportAccRef = useRef<string | null>(null);
  useEffect(() => {
    if (accounts.length === 0) return;
    if (activeTab === 'import' && paramImportAccountId && paramImportAccountId !== lastAppliedImportAccRef.current) {
      if (accounts.some((a) => a.id === paramImportAccountId)) {
        lastAppliedImportAccRef.current = paramImportAccountId;
        setImportAccountId(paramImportAccountId);
        return;
      }
    }
    if (!accounts.some((a) => a.id === importAccountId)) {
      setImportAccountId(accounts[0].id);
    }
  }, [accounts, activeTab, importAccountId, paramImportAccountId]);

  const openAddAccountModal = useCallback(
    (forImport = false, initialClass: AccountClass = 'banking') => {
      setEditingAccount(null);
      setAccountReturnToImport(forImport);
      setAccInstitution('National Bank of Canada');
      setAccName('');
      setAccMask('');
      setAccClass(initialClass);
      setAccSubtype(DEFAULT_SUBTYPE_BY_CLASS[initialClass]);
      setAccCurrency('CAD');
      setAccBalance('');
      setAccCreditLimit('');
      setAccApr('');
      setAccMinPayment('');
      setAccHidden(false);
      setAccountModalOpen(true);
    },
    [],
  );

  const openEditAccountModal = useCallback((acc: DashboardAccountSummary) => {
    setEditingAccount(acc);
    setAccountReturnToImport(false);
    setAccInstitution(acc.institution);
    setAccName(acc.name);
    setAccMask(acc.mask ?? '');
    setAccClass(acc.accountClass);
    setAccSubtype(acc.subtype);
    setAccCurrency(acc.currency);
    setAccBalance(String(acc.balance));
    setAccCreditLimit(acc.creditLimit !== null ? String(acc.creditLimit) : '');
    setAccApr(acc.apr !== null ? String(acc.apr) : '');
    setAccMinPayment(acc.minimumPayment !== null ? String(acc.minimumPayment) : '');
    setAccHidden(acc.isHidden);
    setAccountModalOpen(true);
  }, []);

  // Support ?add=1 (works regardless of initial tab, plus optional ?class= prefill)
  useEffect(() => {
    if (searchParams.get('add') === '1') {
      const rawCls = searchParams.get('class');
      const initialClass = isValidAccountClass(rawCls) ? rawCls : 'banking';
      openAddAccountModal(false, initialClass);
      const next = new URLSearchParams(searchParams);
      next.delete('add');
      if (rawCls) next.delete('class');
      next.set('tab', 'accounts');
      setSearchParams(next, { replace: true });
    }
  }, [openAddAccountModal, searchParams, setSearchParams]);

  // Support ?editAccountId= auto-opening edit modal once accounts load
  useEffect(() => {
    if (loading || accounts.length === 0) return;
    const editId = searchParams.get('editAccountId')?.trim();
    if (!editId) return;
    const target = accounts.find((a) => a.id === editId);
    const next = new URLSearchParams(searchParams);
    next.delete('editAccountId');
    if (target) {
      if (activeTab !== 'accounts') {
        next.set('tab', 'accounts');
      }
      openEditAccountModal(target);
    } else {
      notify('Account not found in this workspace.', 'warning');
    }
    setSearchParams(next, { replace: true });
  }, [accounts, activeTab, loading, notify, openEditAccountModal, searchParams, setSearchParams]);

  const handleSaveAccount = async (e: FormEvent) => {
    e.preventDefault();
    const balanceNum = Number(accBalance);
    if (!accInstitution.trim() || !accName.trim()) {
      notify('Institution and account name are required.', 'warning');
      return;
    }
    if (!Number.isFinite(balanceNum)) {
      notify('Enter a valid numeric balance.', 'warning');
      return;
    }

    const creditLimitNum = accCreditLimit.trim() !== '' ? Number(accCreditLimit) : null;
    const aprNum = accApr.trim() !== '' ? Number(accApr) : null;
    const minPaymentNum = accMinPayment.trim() !== '' ? Number(accMinPayment) : null;

    if (creditLimitNum !== null && !Number.isFinite(creditLimitNum)) {
      notify('Credit limit must be a valid number.', 'warning');
      return;
    }
    if (aprNum !== null && (!Number.isFinite(aprNum) || aprNum < 0 || aprNum > 100)) {
      notify('APR must be between 0 and 100.', 'warning');
      return;
    }
    if (minPaymentNum !== null && (!Number.isFinite(minPaymentNum) || minPaymentNum < 0)) {
      notify('Minimum payment must be non-negative.', 'warning');
      return;
    }

    setSavingAccount(true);
    try {
      if (editingAccount) {
        const updateReq: UpdateAccountRequest = {
          institution: accInstitution.trim(),
          name: accName.trim(),
          mask: accMask.trim() || null,
          accountClass: accClass,
          subtype: accSubtype,
          currency: accCurrency,
          balance: balanceNum,
          creditLimit: creditLimitNum,
          apr: aprNum,
          minimumPayment: minPaymentNum,
          isHidden: accHidden,
        };
        await api.accounts.update(editingAccount.id, updateReq);
        notify(`Updated ${accName.trim()}`, 'success');
      } else {
        const createReq: CreateAccountRequest = {
          institution: accInstitution.trim(),
          name: accName.trim(),
          mask: accMask.trim() || null,
          accountClass: accClass,
          subtype: accSubtype,
          currency: accCurrency,
          balance: balanceNum,
          creditLimit: creditLimitNum,
          apr: aprNum,
          minimumPayment: minPaymentNum,
          isHidden: accHidden,
        };
        const created = await api.accounts.create(createReq);
        notify(`Created ${created.account.name}`, 'success');
        if (accountReturnToImport) {
          setImportAccountId(created.account.id);
        }
      }
      setAccountModalOpen(false);
      await fetchAllData();
      bumpRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save account', 'error');
    } finally {
      setSavingAccount(false);
    }
  };

  const handleToggleHidden = async (acc: DashboardAccountSummary) => {
    try {
      await api.accounts.update(acc.id, { isHidden: !acc.isHidden });
      notify(
        acc.isHidden ? `${acc.name} shown on dashboard` : `${acc.name} hidden from totals`,
        'info',
      );
      await fetchAllData();
      bumpRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update account visibility', 'error');
    }
  };

  const handleConfirmDeleteAccount = async () => {
    if (!deleteTarget) return;
    setDeletingAccount(true);
    try {
      await api.accounts.remove(deleteTarget.id);
      notify(`Deleted ${deleteTarget.name}`, 'success');
      setDeleteTarget(null);
      await fetchAllData();
      bumpRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to delete account', 'error');
    } finally {
      setDeletingAccount(false);
    }
  };

  // Registered Room Handlers
  const availableTaxYears = useMemo(() => {
    const years = new Set<number>([2025, 2026, 2027]);
    for (const r of registeredRooms) years.add(r.taxYear);
    return Array.from(years).sort((a, b) => b - a);
  }, [registeredRooms]);

  const roomsForYear = useMemo(() => {
    return REGISTERED_TYPES.filter((meta) => fhsaEligible || meta.type !== 'fhsa').map((meta) => {
      const found = registeredRooms.find(
        (r) => r.taxYear === selectedTaxYear && r.accountType === meta.type,
      );
      if (found) {
        return { meta, room: found, configured: true };
      }
      const fallbackAnnual = meta.type === 'tfsa' ? 7000 : meta.type === 'fhsa' ? 8000 : 0;
      const placeholder: DashboardRegisteredRoomSummary = {
        id: `placeholder-${selectedTaxYear}-${meta.type}`,
        workspace,
        taxYear: selectedTaxYear,
        accountType: meta.type,
        annualLimit: fallbackAnnual,
        carryForwardRoom: 0,
        ytdContributions: 0,
        ytdWithdrawals: 0,
        ytdMode: 'auto',
        autoYtdContributions: 0,
        accountIds: [],
        notes: null,
        updatedAt: '',
        totalRoom: fallbackAnnual,
        remainingRoom: fallbackAnnual,
        utilizationPct: 0,
      };
      return { meta, room: placeholder, configured: false };
    });
  }, [registeredRooms, selectedTaxYear, workspace, fhsaEligible]);

  const openEditRoomModal = useCallback((room: DashboardRegisteredRoomSummary) => {
    setRoomType(room.accountType);
    setRoomTaxYear(String(room.taxYear));
    setRoomAnnualLimit(String(room.annualLimit));
    setRoomCarryForward(String(room.carryForwardRoom));
    setRoomYtdContributions(String(room.ytdContributions));
    setRoomYtdWithdrawals(String(room.ytdWithdrawals));
    setRoomYtdMode(room.ytdMode === 'manual' ? 'manual' : 'auto');
    setRoomFallbackAutoYtd(room.autoYtdContributions ?? 0);
    setRoomNotes(room.notes ?? '');
    setRoomModalOpen(true);
  }, []);

  // Support ?editRoom=tfsa|rrsp|fhsa auto-opening edit room modal once loaded
  useEffect(() => {
    if (loading) return;
    const rawEditRoom = searchParams.get('editRoom')?.trim() || null;
    if (!isRegisteredRoomType(rawEditRoom)) return;
    const existing =
      registeredRooms.find((r) => r.taxYear === selectedTaxYear && r.accountType === rawEditRoom) ??
      registeredRooms.find((r) => r.accountType === rawEditRoom);
    const fallbackAnnual = rawEditRoom === 'tfsa' ? 7000 : rawEditRoom === 'fhsa' ? 8000 : 0;
    const roomToOpen: DashboardRegisteredRoomSummary = existing ?? {
      id: `placeholder-${selectedTaxYear}-${rawEditRoom}`,
      workspace,
      taxYear: selectedTaxYear,
      accountType: rawEditRoom,
      annualLimit: fallbackAnnual,
      carryForwardRoom: 0,
      ytdContributions: 0,
      ytdWithdrawals: 0,
      ytdMode: 'auto',
      autoYtdContributions: 0,
      accountIds: [],
      notes: null,
      updatedAt: '',
      totalRoom: fallbackAnnual,
      remainingRoom: fallbackAnnual,
      utilizationPct: 0,
    };
    const next = new URLSearchParams(searchParams);
    next.delete('editRoom');
    if (activeTab !== 'accounts') {
      next.set('tab', 'accounts');
    }
    openEditRoomModal(roomToOpen);
    setSearchParams(next, { replace: true });
  }, [
    activeTab,
    loading,
    openEditRoomModal,
    registeredRooms,
    searchParams,
    selectedTaxYear,
    setSearchParams,
    workspace,
  ]);

  const modalAutoYtd = useMemo(() => {
    const yr = Math.round(Number(roomTaxYear));
    const found = registeredRooms.find(
      (r) => r.taxYear === yr && r.accountType === roomType,
    );
    return found?.autoYtdContributions ?? roomFallbackAutoYtd;
  }, [registeredRooms, roomFallbackAutoYtd, roomTaxYear, roomType]);

  const roomPreview = useMemo(() => {
    const annual = Math.max(0, Number(roomAnnualLimit) || 0);
    const carry = Math.max(0, Number(roomCarryForward) || 0);
    const manualOrFallbackYtd = Math.max(0, Number(roomYtdContributions) || 0);
    const effectiveYtd =
      roomYtdMode === 'auto' && modalAutoYtd > 0 ? modalAutoYtd : manualOrFallbackYtd;
    const total = annual + carry;
    const remaining = total - effectiveYtd;
    return { total, remaining, effectiveYtd };
  }, [modalAutoYtd, roomAnnualLimit, roomCarryForward, roomYtdContributions, roomYtdMode]);

  const handleSaveRoom = async (e: FormEvent) => {
    e.preventDefault();
    const taxYearNum = Math.round(Number(roomTaxYear));
    const annualNum = Number(roomAnnualLimit);
    const carryNum = Number(roomCarryForward);
    const ytdContribNum =
      roomYtdMode === 'auto' && modalAutoYtd > 0
        ? modalAutoYtd
        : Number(roomYtdContributions);
    const ytdWithdrawNum = Number(roomYtdWithdrawals);

    if (!Number.isInteger(taxYearNum) || taxYearNum < 2009 || taxYearNum > 2100) {
      notify('Enter a valid tax year (2009–2100).', 'warning');
      return;
    }
    if (
      [annualNum, carryNum, ytdContribNum, ytdWithdrawNum].some(
        (n) => !Number.isFinite(n) || n < 0,
      )
    ) {
      notify('Contribution limits and amounts must be non-negative numbers.', 'warning');
      return;
    }

    setSavingRoom(true);
    try {
      const req: UpsertRegisteredRoomRequest = {
        taxYear: taxYearNum,
        accountType: roomType,
        annualLimit: annualNum,
        carryForwardRoom: carryNum,
        ytdContributions: ytdContribNum,
        ytdWithdrawals: ytdWithdrawNum,
        ytdMode: roomYtdMode,
        notes: roomNotes.trim() || null,
      };
      const res = await api.accounts.upsertRegisteredRoom(req);
      setRegisteredRooms(res.registeredRooms);
      setSelectedTaxYear(taxYearNum);
      setRoomModalOpen(false);
      notify(`Saved ${roomType.toUpperCase()} room for ${taxYearNum}`, 'success');
      await fetchAllData();
      bumpRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save contribution room', 'error');
    } finally {
      setSavingRoom(false);
    }
  };

  // Account Totals & Groups
  const isAccountHidden = useCallback(
    (acc: DashboardAccountSummary) =>
      acc.isHidden ||
      (!fhsaEligible &&
        (acc.subtype === 'fhsa' || acc.name.toLowerCase().includes('fhsa'))),
    [fhsaEligible],
  );

  // Auto-reveal hidden accounts if deep-linked directly to a hidden accountId
  useEffect(() => {
    if (!targetAccountId || showHidden || accounts.length === 0) return;
    const match = accounts.find((a) => a.id === targetAccountId);
    if (match && isAccountHidden(match)) {
      setShowHidden(true);
    }
  }, [accounts, isAccountHidden, showHidden, targetAccountId]);

  const visibleAccounts = useMemo(
    () => (showHidden ? accounts : accounts.filter((a) => !isAccountHidden(a))),
    [accounts, showHidden, isAccountHidden],
  );

  const hiddenCount = useMemo(
    () => accounts.filter((a) => isAccountHidden(a)).length,
    [accounts, isAccountHidden],
  );

  const totals = useMemo(() => {
    let assetsCad = 0;
    let liabilitiesCad = 0;
    for (const acc of accounts) {
      if (isAccountHidden(acc)) continue;
      if (acc.totalValueCad >= 0) assetsCad += acc.totalValueCad;
      else liabilitiesCad += Math.abs(acc.totalValueCad);
    }
    return {
      assetsCad,
      liabilitiesCad,
      netCad: assetsCad - liabilitiesCad,
      activeCount: accounts.filter((a) => !isAccountHidden(a)).length,
    };
  }, [accounts, isAccountHidden]);

  const groupedAccounts = useMemo(() => {
    return ACCOUNT_CLASS_GROUPS.filter((group) => {
      if (classFilter && group.accountClass !== classFilter) return false;
      if (groupFilter && group.groupKind !== groupFilter) return false;
      return true;
    })
      .map((group) => {
        const items = visibleAccounts.filter((a) => {
          if (a.accountClass !== group.accountClass) return false;
          if (accountConnectionFilter && a.connectionId !== accountConnectionFilter) return false;
          return true;
        });
        const groupTotalCad = items.reduce((sum, a) => sum + a.totalValueCad, 0);
        return { ...group, items, groupTotalCad };
      })
      .filter((g) => g.items.length > 0);
  }, [accountConnectionFilter, classFilter, groupFilter, visibleAccounts]);

  const filterConnectionName = useMemo(() => {
    if (!accountConnectionFilter) return null;
    return (
      connections.find((c) => c.id === accountConnectionFilter)?.institutionName ??
      accountConnectionFilter
    );
  }, [accountConnectionFilter, connections]);

  const filteredConnections = useMemo(() => {
    return connections.filter((c) => {
      if (syncStatusFilter && c.status !== syncStatusFilter) return false;
      if (syncProviderFilter && c.provider !== syncProviderFilter) return false;
      return true;
    });
  }, [connections, syncProviderFilter, syncStatusFilter]);

  const hasActiveAccountFilter = Boolean(
    classFilter || groupFilter || accountConnectionFilter,
  );

  const clearAccountFilterParam = useCallback(
    (key: 'class' | 'group' | 'connectionId') => {
      const next = new URLSearchParams(searchParams);
      next.delete(key);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const clearAllAccountFilters = useCallback(() => {
    const next = new URLSearchParams(searchParams);
    next.delete('class');
    next.delete('group');
    next.delete('connectionId');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const handleGroupKpiClick = useCallback(
    (group: GroupFilter) => {
      const next = new URLSearchParams(searchParams);
      if (groupFilter === group) {
        next.delete('group');
      } else {
        next.set('group', group);
      }
      next.delete('class');
      setSearchParams(next, { replace: true });
      window.setTimeout(() => {
        triggerFlash(document.getElementById('accounts-ledger-groups'), 'start');
      }, 40);
    },
    [groupFilter, searchParams, setSearchParams, triggerFlash],
  );

  const handleSetSyncStatusFilter = useCallback(
    (status: ConnectionStatus | null) => {
      const next = new URLSearchParams(searchParams);
      if (status) {
        next.set('status', status);
      } else {
        next.delete('status');
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // Smooth-scroll & highlight target accountId, group, section=rooms, or room= on tab=accounts
  const lastAccountTabScrollRef = useRef<string>('');
  useEffect(() => {
    const hasScrollTarget = Boolean(
      targetAccountId || targetRoomType || paramSection === 'rooms' || hasRoomsHash || groupFilter,
    );
    if (activeTab !== 'accounts' || !hasScrollTarget) {
      lastAccountTabScrollRef.current = '';
      return;
    }
    if (loading) return;

    if (targetAccountId && accounts.length > 0) {
      const key = `${workspace}:acc:${targetAccountId}`;
      if (lastAccountTabScrollRef.current === key) return;
      const el = document.getElementById(`account-row-${targetAccountId}`);
      if (el) {
        lastAccountTabScrollRef.current = key;
        triggerFlash(el, 'center');
      }
      return;
    }

    if (targetRoomType) {
      const key = `${workspace}:room:${targetRoomType}`;
      if (lastAccountTabScrollRef.current === key) return;
      const el = document.getElementById(`room-card-${targetRoomType}`);
      if (el) {
        lastAccountTabScrollRef.current = key;
        triggerFlash(el, 'center');
      }
      return;
    }

    if (paramSection === 'rooms' || hasRoomsHash) {
      const key = `${workspace}:rooms`;
      if (lastAccountTabScrollRef.current === key) return;
      const el = document.getElementById('registered-rooms');
      if (el) {
        lastAccountTabScrollRef.current = key;
        triggerFlash(el, 'start');
      }
      return;
    }

    if (groupFilter) {
      const key = `${workspace}:group:${groupFilter}`;
      if (lastAccountTabScrollRef.current === key) return;
      const el = document.getElementById('accounts-ledger-groups');
      if (el) {
        lastAccountTabScrollRef.current = key;
        triggerFlash(el, 'start');
      }
    }
  }, [
    accounts.length,
    activeTab,
    groupFilter,
    hasRoomsHash,
    loading,
    paramSection,
    targetAccountId,
    targetRoomType,
    triggerFlash,
    workspace,
  ]);

  // Live Sync Handlers
  const notifyPlaidSyncResult = useCallback(
    (
      institutionName: string,
      res: {
        accountsSynced: number;
        transactionsSynced: number;
        pendingReviewCount?: number;
        dateRange?: { from: string; to: string } | null;
      },
    ) => {
      const pendingCount = res.pendingReviewCount ?? 0;
      if (pendingCount > 0) {
        notify({
          title: `${institutionName} synced`,
          message: `${res.transactionsSynced} transaction${res.transactionsSynced === 1 ? '' : 's'} synced (${pendingCount} pending review)`,
          tone: 'success',
          actionLabel: 'Review New Items',
          actionTo: buildTransactionsHref({ review: true }),
        });
      } else if (res.transactionsSynced > 0) {
        notify({
          title: `${institutionName} synced`,
          message: `${res.transactionsSynced} transaction${res.transactionsSynced === 1 ? '' : 's'} synced across ${res.accountsSynced} account${res.accountsSynced === 1 ? '' : 's'}`,
          tone: 'success',
          actionLabel: 'View Transactions',
          actionTo: buildTransactionsHref({
            ...(res.dateRange?.from ? { from: res.dateRange.from } : {}),
            ...(res.dateRange?.to ? { to: res.dateRange.to } : {}),
            includeTransfers: true,
          }),
        });
      } else {
        notify({
          title: `${institutionName} up to date`,
          message: `Synced ${res.accountsSynced} account${res.accountsSynced === 1 ? '' : 's'}`,
          tone: 'success',
          actionLabel: 'Open Banking',
          actionTo: buildBankingHref(),
        });
      }
    },
    [notify],
  );

  const handleSavePlaidCreds = async (e: FormEvent) => {
    e.preventDefault();
    const payload: SaveCredentialsRequest = {
      plaidEnv: plaidEnvInput,
    };
    if (plaidClientIdInput.trim()) payload.plaidClientId = plaidClientIdInput.trim();
    if (plaidSecretInput.trim()) payload.plaidSecret = plaidSecretInput.trim();

    if (!credentials?.plaidConfigured && (!payload.plaidClientId || !payload.plaidSecret)) {
      notify('Enter both Plaid Client ID and Secret.', 'warning');
      return;
    }

    setSavingPlaidCreds(true);
    try {
      const status = await api.connections.saveCredentials(payload);
      setCredentials(status);
      setPlaidClientIdInput('');
      setPlaidSecretInput('');
      notify('Plaid credentials encrypted & saved locally', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save Plaid credentials', 'error');
    } finally {
      setSavingPlaidCreds(false);
    }
  };

  const handleSaveSnapCreds = async (e: FormEvent) => {
    e.preventDefault();
    const payload: SaveCredentialsRequest = {};
    if (snapClientIdInput.trim()) payload.snaptradeClientId = snapClientIdInput.trim();
    if (snapConsumerKeyInput.trim()) payload.snaptradeConsumerKey = snapConsumerKeyInput.trim();

    if (!payload.snaptradeClientId && !payload.snaptradeConsumerKey) {
      notify('Enter your SnapTrade Client ID and Consumer Key.', 'warning');
      return;
    }

    setSavingSnapCreds(true);
    try {
      const status = await api.connections.saveCredentials(payload);
      setCredentials(status);
      setSnapClientIdInput('');
      setSnapConsumerKeyInput('');
      notify('SnapTrade credentials encrypted & saved locally', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save SnapTrade credentials', 'error');
    } finally {
      setSavingSnapCreds(false);
    }
  };

  const handleLaunchPlaidLink = async (sessionOverride?: {
    token: PlaidLinkTokenResponse;
    connectionId?: string;
  }) => {
    const activeSession = sessionOverride ?? plaidTokenSession;
    if (!activeSession) return;
    setLaunchingPlaidLink(true);
    try {
      await loadPlaidLinkScript();
      const plaidGlobal = (window as unknown as PlaidWindowGlobal).Plaid;
      if (!plaidGlobal) {
        throw new Error('Plaid Link unavailable after script load');
      }

      const handler = plaidGlobal.create({
        token: activeSession.token.linkToken,
        onSuccess: async (publicToken, metadata) => {
          try {
            if (activeSession.token.mode === 'update' && activeSession.connectionId) {
              const res = await api.connections.syncPlaid(activeSession.connectionId);
              if (res.connection.status === 'needs_reauth') {
                notify({
                  title: `${res.connection.institutionName} sync needs attention`,
                  message:
                    '2FA refresh did not complete. Please reconnect in Plaid Update Mode.',
                  tone: 'warning',
                  actionLabel: 'Open Account Sync',
                  actionTo: buildAccountsHref({
                    tab: 'sync',
                    connectionId: activeSession.connectionId,
                  }),
                });
              } else {
                notifyPlaidSyncResult(res.connection.institutionName, res);
              }
            } else {
              const res = await api.connections.exchangePlaidToken({
                publicToken,
                institutionId: metadata?.institution?.institution_id,
                institutionName: metadata?.institution?.name || 'National Bank of Canada',
              });
              notifyPlaidSyncResult(res.connection.institutionName, res);
            }
            setPlaidTokenSession(null);
            await fetchAllData();
            bumpRefresh();
          } catch (err) {
            notify({
              title: 'Account sync failed',
              message: err instanceof Error ? err.message : 'Plaid exchange/sync failed',
              tone: 'error',
              actionLabel: 'Open Account Sync',
              actionTo: buildAccountsHref({
                tab: 'sync',
                connectionId: activeSession.connectionId,
              }),
            });
          }
        },
        onExit: (err) => {
          if (err?.display_message || err?.error_message) {
            notify(err.display_message || err.error_message || 'Plaid Link closed', 'warning');
          }
        },
      });
      handler.open();
    } catch (err) {
      notify(
        err instanceof Error
          ? `${err.message}. Click Launch Plaid Link UI below or paste a public_token.`
          : 'Unable to open Plaid Link UI',
        'warning',
      );
    } finally {
      setLaunchingPlaidLink(false);
    }
  };

  const handleCreatePlaidLinkToken = async (
    mode: 'connect' | 'update',
    explicitConnectionId?: string,
  ) => {
    const connId = explicitConnectionId || selectedUpdateConnId;
    if (mode === 'update' && !connId) {
      notify('Select an existing Plaid connection to reconnect in Update Mode.', 'warning');
      return;
    }
    setCreatingPlaidToken(mode);
    void loadPlaidLinkScript().catch(() => {});
    try {
      const token = await api.connections.createPlaidLinkToken(
        mode === 'update' ? { mode: 'update', connectionId: connId } : { mode: 'connect' },
      );
      const nextSession = { token, connectionId: mode === 'update' ? connId : undefined };
      setPlaidTokenSession(nextSession);
      await handleLaunchPlaidLink(nextSession);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create Plaid link token', 'error');
    } finally {
      setCreatingPlaidToken(null);
    }
  };

  const handleExchangePublicToken = async (e: FormEvent) => {
    e.preventDefault();
    if (!publicTokenInput.trim()) {
      notify('Enter a Plaid public_token to exchange.', 'warning');
      return;
    }
    setExchangingToken(true);
    try {
      const res = await api.connections.exchangePlaidToken({
        publicToken: publicTokenInput.trim(),
        institutionName: exchangeInstName.trim() || 'National Bank of Canada',
        institutionId: exchangeInstId.trim() || undefined,
      });
      setPublicTokenInput('');
      setPlaidTokenSession(null);
      notifyPlaidSyncResult(res.connection.institutionName, res);
      await fetchAllData();
      bumpRefresh();
    } catch (err) {
      notify({
        title: 'Account sync failed',
        message: err instanceof Error ? err.message : 'Plaid token exchange failed',
        tone: 'error',
        actionLabel: 'Open Account Sync',
        actionTo: buildAccountsHref({ tab: 'sync' }),
      });
    } finally {
      setExchangingToken(false);
    }
  };

  const handleCreateSnapTradePortal = async () => {
    setCreatingSnapUrl(true);
    try {
      const res = await api.connections.createSnapTradePortalUrl({
        broker: snapBrokerInput.trim() || 'NATIONAL-BANK-DIRECT-BROKERAGE',
      });
      setSnapPortalUrl(res.redirectUri);
      notify('SnapTrade 2FA portal URL ready', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create SnapTrade portal URL', 'error');
    } finally {
      setCreatingSnapUrl(false);
    }
  };

  const handleSyncConnection = async (conn: ConnectionItem) => {
    setSyncingConnId(conn.id);
    const syncLink = buildAccountsHref({ tab: 'sync', connectionId: conn.id });
    try {
      if (conn.provider === 'plaid') {
        const res = await api.connections.syncPlaid(conn.id);
        if (res.connection.status === 'needs_reauth') {
          notify({
            title: `${res.connection.institutionName} sync needs attention`,
            message:
              'National Bank 2FA expired: use Reconnect (Plaid Update Mode) to refresh without using another Trial Item.',
            tone: 'warning',
            actionLabel: 'Open Account Sync',
            actionTo: syncLink,
          });
        } else {
          notifyPlaidSyncResult(res.connection.institutionName, res);
        }
      } else {
        const res = await api.connections.syncSnapTrade();
        notify({
          title: `${res.connection?.institutionName || conn.institutionName} synced`,
          message: `Updated ${res.holdingsSynced} holding${res.holdingsSynced === 1 ? '' : 's'} and ${res.activitiesSynced} activit${res.activitiesSynced === 1 ? 'y' : 'ies'}`,
          tone: 'success',
          actionLabel: 'View Investments',
          actionTo: buildInvestmentsHref(),
        });
      }
      await fetchAllData();
      bumpRefresh();
    } catch (err) {
      notify({
        title: `${conn.institutionName} failed to sync`,
        message: err instanceof Error ? err.message : 'Sync failed',
        tone: 'error',
        actionLabel: 'Open Account Sync',
        actionTo: syncLink,
      });
    } finally {
      setSyncingConnId(null);
    }
  };

  const handleSyncSnapTradeDirect = async () => {
    setSyncingConnId('snaptrade-direct');
    const snapConn = connections.find((c) => c.provider === 'snaptrade');
    const syncLink = buildAccountsHref({
      tab: 'sync',
      connectionId: snapConn?.id,
    });
    try {
      const res = await api.connections.syncSnapTrade();
      notify({
        title: `${res.connection?.institutionName || 'NBDB'} synced`,
        message: `Updated ${res.holdingsSynced} holding${res.holdingsSynced === 1 ? '' : 's'} and ${res.activitiesSynced} activit${res.activitiesSynced === 1 ? 'y' : 'ies'}`,
        tone: 'success',
        actionLabel: 'View Investments',
        actionTo: buildInvestmentsHref(),
      });
      await fetchAllData();
      bumpRefresh();
    } catch (err) {
      notify({
        title: 'NBDB failed to sync',
        message: err instanceof Error ? err.message : 'SnapTrade sync failed',
        tone: 'error',
        actionLabel: 'Open Account Sync',
        actionTo: syncLink,
      });
    } finally {
      setSyncingConnId(null);
    }
  };

  const handleToggleAutoSync = async () => {
    if (!autoSyncStatus) return;
    setUpdatingAutoSync(true);
    try {
      const next = await api.connections.updateAutoSync({ enabled: !autoSyncStatus.enabled });
      setAutoSyncStatus(next);
      notify(
        next.enabled
          ? `Automatic background sync enabled (every ${next.intervalHours}h)`
          : 'Automatic background sync paused',
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update auto-sync setting', 'error');
    } finally {
      setUpdatingAutoSync(false);
    }
  };

  const handleChangeAutoSyncInterval = async (intervalHours: number) => {
    setUpdatingAutoSync(true);
    try {
      const next = await api.connections.updateAutoSync({ intervalHours });
      setAutoSyncStatus(next);
      notify(`Automatic sync schedule set to every ${next.intervalHours}h`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update auto-sync interval', 'error');
    } finally {
      setUpdatingAutoSync(false);
    }
  };

  const handleRunAutoSyncNow = async () => {
    setRunningAutoSync(true);
    try {
      const res = await api.connections.runAutoSyncNow();
      setAutoSyncStatus(res.status);
      if (res.skipped && res.reason === 'NO_ELIGIBLE_CONNECTIONS') {
        notify('Connect National Bank or NBDB first to run Sync All.', 'info');
      } else if (res.skipped && res.reason === 'DEMO_WORKSPACE') {
        notify({
          title: 'Demo Mode active',
          message: 'Switch to My Real Data to sync live bank & brokerage connections.',
          tone: 'info',
          actionLabel: 'Workspace Settings',
          actionTo: buildSettingsHref({ section: 'workspace' }),
        });
      } else {
        await fetchAllData();
        bumpRefresh();
        if (res.failedConnections > 0 || res.needsReauth > 0) {
          const updatedConns = await api.connections.list().catch(() => null);
          const brokenConn = updatedConns?.connections.find(
            (c) => c.status === 'error' || c.status === 'needs_reauth',
          );
          if (updatedConns) {
            setConnections(updatedConns.connections);
          }
          const parts: string[] = [];
          if (res.needsReauth > 0) parts.push(`${res.needsReauth} need 2FA refresh`);
          if (res.failedConnections > 0) parts.push(`${res.failedConnections} failed`);
          notify({
            title: brokenConn
              ? `${brokenConn.institutionName} failed to sync`
              : 'Some accounts failed to sync',
            message: parts.join(' · '),
            tone: res.failedConnections > 0 ? 'error' : 'warning',
            actionLabel: 'Open Account Sync',
            actionTo: buildAccountsHref({
              tab: 'sync',
              connectionId: brokenConn?.id,
            }),
          });
        } else {
          const syncedDetails = res.details.filter((d) => d.status === 'synced');
          const totalTx = syncedDetails.reduce((s, d) => s + (d.transactionsSynced ?? 0), 0);
          const totalHoldings = syncedDetails.reduce((s, d) => s + (d.holdingsSynced ?? 0), 0);
          const pendingCount = syncedDetails.reduce((s, d) => s + (d.pendingReviewCount ?? 0), 0);

          if (pendingCount > 0) {
            notify({
              title: 'All connections synced',
              message: `${totalTx} transaction${totalTx === 1 ? '' : 's'} synced (${pendingCount} pending review)`,
              tone: 'success',
              actionLabel: 'Review New Items',
              actionTo: buildTransactionsHref({ review: true }),
            });
          } else if (totalTx > 0) {
            const ranges = syncedDetails
              .map((d) => d.dateRange)
              .filter((r): r is { from: string; to: string } => Boolean(r?.from && r?.to));
            const from = ranges.length > 0 ? ranges.map((r) => r.from).sort()[0] : undefined;
            const to = ranges.length > 0 ? ranges.map((r) => r.to).sort().slice(-1)[0] : undefined;
            notify({
              title: 'All connections synced',
              message: `${totalTx} transaction${totalTx === 1 ? '' : 's'} synced across ${res.syncedConnections} connection${res.syncedConnections === 1 ? '' : 's'}`,
              tone: 'success',
              actionLabel: 'View Transactions',
              actionTo: buildTransactionsHref({ from, to, includeTransfers: true }),
            });
          } else if (totalHoldings > 0) {
            notify({
              title: 'Brokerage holdings synced',
              message: `Updated ${totalHoldings} holding${totalHoldings === 1 ? '' : 's'}`,
              tone: 'success',
              actionLabel: 'View Investments',
              actionTo: buildInvestmentsHref(),
            });
          } else {
            notify({
              title: 'All accounts up to date',
              message: `Checked ${res.syncedConnections} connection${res.syncedConnections === 1 ? '' : 's'}`,
              tone: 'success',
              actionLabel: 'Open Banking',
              actionTo: buildBankingHref(),
            });
          }
        }
      }
    } catch (err) {
      notify({
        title: 'Account sync failed',
        message: err instanceof Error ? err.message : 'Sync All failed',
        tone: 'error',
        actionLabel: 'Open Account Sync',
        actionTo: buildAccountsHref({ tab: 'sync' }),
      });
    } finally {
      setRunningAutoSync(false);
    }
  };

  const handleConfirmDisconnect = async () => {
    if (!disconnectTarget) return;
    setDisconnecting(true);
    try {
      await api.connections.remove(disconnectTarget.id);
      notify(`Disconnected ${disconnectTarget.institutionName}`, 'info');
      setDisconnectTarget(null);
      await fetchAllData();
      bumpRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to disconnect institution', 'error');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleCopyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      notify(`Copied ${label} to clipboard`, 'info');
    } catch {
      notify('Unable to copy to clipboard', 'warning');
    }
  };

  // Statement Importer Handlers
  const handleFileSelected = async (file: File) => {
    try {
      const text = await readStatementFileText(file);
      setImportFileName(file.name);
      setImportContent(text);
      setPreviewResult(null);
      setPreviewRows([]);
      setLastImportReceipt(null);

      if (!isValidImportSource(paramImportSource)) {
        setImportSource('auto');
      }
      notify(`Loaded ${file.name} (${file.size.toLocaleString()} bytes)`, 'info');
    } catch {
      notify('Unable to read statement file', 'error');
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await handleFileSelected(file);
    }
  };

  const handlePreviewImport = async () => {
    if (!importContent.trim()) {
      notify('Upload a CSV/OFX/QFX file or paste raw statement text first.', 'warning');
      return;
    }
    setPreviewLoading(true);
    setLastImportReceipt(null);
    try {
      const result = await api.connections.previewImport({
        content: importContent,
        fileName: importFileName || undefined,
        sourceType: importSource === 'auto' ? undefined : importSource,
        accountId: importAccountId || null,
      });
      setPreviewResult(result);
      setPreviewRows(result.rows);
      if (result.totalRows === 0) {
        notify('Statement parsed, but 0 rows were detected. Check format or delimiter.', 'warning');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to parse statement', 'error');
    } finally {
      setPreviewLoading(false);
    }
  };

  const toggleImportRow = (rowIndex: number) => {
    setPreviewRows((prev) =>
      prev.map((r) => (r.rowIndex === rowIndex ? { ...r, selected: !r.selected } : r)),
    );
  };

  const selectAllNonDup = (selected: boolean) => {
    setPreviewRows((prev) =>
      prev.map((r) => (r.isDuplicate && skipDuplicates ? r : { ...r, selected })),
    );
  };

  const effectiveSelectedCount = useMemo(() => {
    return previewRows.filter((r) => r.selected && !(skipDuplicates && r.isDuplicate)).length;
  }, [previewRows, skipDuplicates]);

  const handleConfirmImport = async () => {
    if (!previewResult) return;
    if (!importAccountId) {
      notify('Select or create a target account before confirming import.', 'warning');
      return;
    }
    if (effectiveSelectedCount === 0) {
      notify('Select at least one non-duplicate row to import.', 'warning');
      return;
    }

    setConfirmingImport(true);
    try {
      const res = await api.connections.confirmImport({
        accountId: importAccountId,
        sourceType: previewResult.sourceType,
        rows: previewRows,
        skipDuplicates,
      });
      setLastImportReceipt(res);
      setPreviewResult(null);
      setPreviewRows([]);
      const targetAcctId = res.accountId || importAccountId;
      const importedCount = res.importedTransactions + res.importedActivities;
      const hasReview = (res.pendingReviewCount ?? 0) > 0 && res.importedTransactions > 0;
      notify({
        title: 'Import complete',
        message: `Imported ${importedCount} ${res.importedActivities > 0 && res.importedTransactions === 0 ? 'activities' : 'entries'} (${res.skippedDuplicates} duplicates skipped)`,
        tone: 'success',
        actionLabel: hasReview
          ? 'Review New Items'
          : res.importedActivities > 0 && res.importedTransactions === 0
            ? 'View Activity'
            : 'View Transactions',
        actionTo: hasReview
          ? buildTransactionsHref({ review: true })
          : res.importedActivities > 0 && res.importedTransactions === 0
            ? buildInvestmentsHref({ tab: 'activity', activityAccountId: targetAcctId })
            : buildTransactionsHref({
                accountId: targetAcctId,
                importBatchId: res.importBatchId,
                from: res.dateRange?.from,
                to: res.dateRange?.to,
              }),
      });
      await fetchAllData();
      bumpRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to confirm import', 'error');
    } finally {
      setConfirmingImport(false);
    }
  };

  const hasSyncAlert = connections.some(
    (c) => c.status === 'needs_reauth' || c.status === 'error',
  );

  const tabOptions: SegmentedOption<AccountsTab>[] = [
    {
      value: 'accounts',
      label: 'Accounts & Room',
      badge: <span className="text-muted tabular-nums">({accounts.length})</span>,
    },
    {
      value: 'sync',
      label: 'Live Sync ($0/mo)',
      dotTone: hasSyncAlert ? 'warning' : connections.length > 0 ? 'positive' : undefined,
    },
    {
      value: 'import',
      label: 'Statement Importer',
    },
  ];

  const receiptAccountId = lastImportReceipt?.accountId || importAccountId;

  return (
    <div className="stack-lg">
      <div className="page-floating-actions-bar">
        <div className="page-glass-pill">
          <SegmentedControl
            ariaLabel="Accounts sections"
            options={tabOptions}
            value={activeTab}
            onChange={handleTabChange}
          />
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => openAddAccountModal(false)}
          >
            <Plus size={14} />
            <span>Add Account</span>
          </button>
        </div>
      </div>

      <div className="page-header page-header--glass">
        <div className="page-header-copy">
          <div className="page-title-row">
            <PageBackButton />
            <h1 className="page-title">Accounts &amp; Sync</h1>
          </div>
          <p className="page-subtitle">
            National Bank &amp; NBDB ledger, CRA registered limits, $0/mo connectors, and CSV/OFX
            import.
          </p>
        </div>
      </div>

      {/* TAB 1: ACCOUNTS & REGISTERED ROOM */}
      {activeTab === 'accounts' ? (
        <div className="stack-lg">
          {/* Top Summary Strip */}
          <div className="accounts-summary-bar">
            <KpiCard
              label="Total Assets (CAD)"
              value={<MoneyText amount={totals.assetsCad} currency="CAD" />}
              subtitle={groupFilter === 'assets' ? 'Filtered · click to show all' : 'Filter asset groups'}
              onClick={() => handleGroupKpiClick('assets')}
              title="Filter asset account groups"
            />

            <KpiCard
              label="Total Liabilities (CAD)"
              value={<MoneyText amount={totals.liabilitiesCad} currency="CAD" />}
              subtitle={
                groupFilter === 'liabilities'
                  ? 'Filtered · click to show all'
                  : 'Filter credit & loan groups'
              }
              onClick={() => handleGroupKpiClick('liabilities')}
              title="Filter liability account groups"
              action={
                <Link
                  to={buildPlannerHref({ focus: 'debt' })}
                  className="inline-jump-link"
                  title="Model debt paydown in Planning Lab"
                >
                  Paydown →
                </Link>
              }
            />

            <KpiCard
              label="Net Balance (CAD)"
              value={<MoneyText amount={totals.netCad} currency="CAD" />}
              subtitle="Net worth overview"
              to={buildOverviewHref()}
              title="Open Net Worth Overview"
            />

            <div className="kpi-card">
              <span className="kpi-card-label">Active Accounts</span>
              <div className="kpi-card-value tabular-nums">{totals.activeCount}</div>
              <div className="kpi-card-meta">
                <Link
                  to={buildSettingsHref({ section: 'fx' })}
                  className="inline-jump-link"
                  title="Manage USD/CAD exchange rate override in Settings"
                >
                  FX 1 USD = {effectiveFx.toFixed(3)} CAD
                </Link>
                {hiddenCount > 0 ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => toggleShowHidden()}
                  >
                    {showHidden ? 'Hide archived' : `Show ${hiddenCount} hidden`}
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {hasActiveAccountFilter ? (
            <div className="accounts-filter-bar" role="status">
              <div className="accounts-filter-chips">
                {groupFilter ? (
                  <span className="accounts-filter-chip">
                    Group: {groupFilter === 'assets' ? 'Assets' : 'Liabilities'}
                    <button
                      type="button"
                      className="accounts-filter-chip-btn"
                      onClick={() => clearAccountFilterParam('group')}
                      aria-label="Clear group filter"
                    >
                      <X size={13} />
                    </button>
                  </span>
                ) : null}
                {classFilter ? (
                  <span className="accounts-filter-chip">
                    Class:{' '}
                    {ACCOUNT_CLASS_GROUPS.find((g) => g.accountClass === classFilter)?.title ??
                      classFilter}
                    <button
                      type="button"
                      className="accounts-filter-chip-btn"
                      onClick={() => clearAccountFilterParam('class')}
                      aria-label="Clear class filter"
                    >
                      <X size={13} />
                    </button>
                  </span>
                ) : null}
                {accountConnectionFilter ? (
                  <span className="accounts-filter-chip">
                    Connection: {filterConnectionName}
                    <Link
                      to={buildAccountsHref({ tab: 'sync', connectionId: accountConnectionFilter })}
                      className="inline-jump-link"
                    >
                      Sync →
                    </Link>
                    <button
                      type="button"
                      className="accounts-filter-chip-btn"
                      onClick={() => clearAccountFilterParam('connectionId')}
                      aria-label="Clear connection filter"
                    >
                      <X size={13} />
                    </button>
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={clearAllAccountFilters}
              >
                Show all accounts
              </button>
            </div>
          ) : null}

          {/* Grouped Ledger Cards */}
          {loading && accounts.length === 0 ? (
            <div className="card">
              <div className="card-body stack-md">
                <div className="skeleton-block" style={{ height: 22, width: 180 }} />
                <div className="skeleton-block" style={{ height: 64 }} />
                <div className="skeleton-block" style={{ height: 64 }} />
              </div>
            </div>
          ) : groupedAccounts.length === 0 ? (
            hasActiveAccountFilter && accounts.length > 0 ? (
              <div className="card" id="accounts-ledger-groups">
                <EmptyState
                  compact
                  icon={<Landmark size={20} />}
                  title="No accounts match the active filter"
                  description="Clear the filter or show hidden accounts to view the full ledger."
                  action={
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={clearAllAccountFilters}
                    >
                      Show All Accounts
                    </button>
                  }
                  secondaryAction={
                    hiddenCount > 0 && !showHidden ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => toggleShowHidden(true)}
                      >
                        Show {hiddenCount} hidden
                      </button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <div className="card" id="accounts-ledger-groups">
                <EmptyState
                  icon={<Landmark size={22} />}
                  title="No accounts in this workspace"
                  description="Add a manual National Bank or NBDB account, import a CSV/OFX statement, or link a $0/mo live connector."
                  action={
                    <div className="row row-wrap" style={{ justifyContent: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => openAddAccountModal(false)}
                      >
                        <Plus size={15} />
                        <span>Add Account</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => handleTabChange('import')}
                      >
                        <Upload size={15} />
                        <span>Statement Importer</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => handleTabChange('sync')}
                      >
                        <Link2 size={15} />
                        <span>Live Sync</span>
                      </button>
                    </div>
                  }
                />
              </div>
            )
          ) : (
            <div id="accounts-ledger-groups" className="stack-md">
              {groupedAccounts.map((group) => {
                const portalLinks =
                  group.accountClass === 'investment'
                    ? resolveInstitutionLinks(group.items, 'brokerage')
                    : group.accountClass === 'banking' || group.accountClass === 'credit'
                      ? resolveInstitutionLinks(group.items, 'bank')
                      : [];
                return (
                  <section key={group.accountClass} className="card">
                    <div className="card-header">
                      <div>
                        <h2 className="card-title">{group.title}</h2>
                        <p className="card-subtitle">{group.subtitle}</p>
                      </div>
                      <div className="accounts-group-header-meta">
                        {group.accountClass === 'banking' ? (
                          <Link
                            to={buildBankingHref({ section: 'cash' })}
                            className="inline-jump-link"
                          >
                            Banking View →
                          </Link>
                        ) : group.accountClass === 'credit' ? (
                          <Link
                            to={buildBankingHref({ section: 'credit' })}
                            className="inline-jump-link"
                          >
                            Credit &amp; LOCs →
                          </Link>
                        ) : group.accountClass === 'investment' ? (
                          <Link to={buildInvestmentsHref()} className="inline-jump-link">
                            Investments →
                          </Link>
                        ) : group.accountClass === 'liability' ? (
                          <Link
                            to={buildPlannerHref({ focus: 'debt' })}
                            className="inline-jump-link"
                          >
                            Model Debt Paydown →
                          </Link>
                        ) : (
                          <Link to={buildOverviewHref()} className="inline-jump-link">
                            Net Worth →
                          </Link>
                        )}
                        <InstitutionLinkButton
                          size="sm"
                          links={portalLinks}
                          fallbackLabel="Portal"
                        />
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => openAddAccountModal(false, group.accountClass)}
                          title={`Add ${group.title} account`}
                        >
                          <Plus size={14} />
                          <span>Add</span>
                        </button>
                        <span className="text-muted tabular-nums" style={{ fontSize: '0.8rem' }}>
                          {group.items.length} {group.items.length === 1 ? 'account' : 'accounts'}
                        </span>
                        <span className="accounts-group-total">
                          <MoneyText amount={group.groupTotalCad} currency="CAD" />
                        </span>
                      </div>
                    </div>

                    <div className="card-body-flush">
                      {group.items.map((acc) => {
                        const creditUtilPct =
                          acc.accountClass === 'credit' && acc.creditLimit && acc.creditLimit > 0
                            ? (Math.abs(acc.balance) / acc.creditLimit) * 100
                            : null;
                        const primaryHref = getAccountPrimaryHref(acc);
                        const syncConnHref = acc.connectionId
                          ? buildAccountsHref({ tab: 'sync', connectionId: acc.connectionId })
                          : buildAccountsHref({ tab: 'sync' });
                        const investAccHref = buildInvestmentsHref({ accountId: acc.id });

                        return (
                          <div
                            key={acc.id}
                            id={`account-row-${acc.id}`}
                            className={`accounts-ledger-row accounts-ledger-row--interactive is-clickable${
                              acc.isHidden ? ' is-hidden-account' : ''
                            }`}
                            onClick={() => navigate(primaryHref)}
                          >
                            <div className="accounts-row-main">
                              <div className="accounts-row-title">
                                <Link
                                  to={primaryHref}
                                  className="accounts-row-name accounts-row-link"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {acc.name}
                                </Link>
                                {acc.mask ? (
                                  <span className="accounts-row-mask">•••• {acc.mask}</span>
                                ) : null}
                                <StatusBadge
                                  tone="neutral"
                                  label={getSubtypeLabel(acc.subtype)}
                                />
                                {acc.source === 'plaid' || acc.source === 'snaptrade' ? (
                                  <StatusBadge
                                    tone="benchmark"
                                    label={SOURCE_LABELS[acc.source]}
                                    to={syncConnHref}
                                    onClick={(e) => e.stopPropagation()}
                                    title="Inspect live sync connection"
                                  />
                                ) : (
                                  <StatusBadge tone="neutral" label={SOURCE_LABELS[acc.source]} />
                                )}
                                {acc.isHidden ? (
                                  <StatusBadge tone="warning" label="Hidden" />
                                ) : null}
                              </div>

                              <div className="accounts-row-meta">
                                <span>{acc.institution}</span>
                                {acc.accountClass === 'investment' ? (
                                  <>
                                    <span>·</span>
                                    <Link
                                      to={investAccHref}
                                      className="accounts-meta-link"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      Holdings{' '}
                                      <MoneyText amount={acc.holdingsValueCad} currency="CAD" />
                                    </Link>
                                    <span>·</span>
                                    <Link
                                      to={investAccHref}
                                      className="accounts-meta-link"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      Cash{' '}
                                      <MoneyText
                                        amount={acc.balance}
                                        currency={acc.currency}
                                        showCurrencyCode
                                      />
                                    </Link>
                                  </>
                                ) : null}
                                {acc.creditLimit !== null ? (
                                  <>
                                    <span>·</span>
                                    <span>
                                      Limit{' '}
                                      <MoneyText amount={acc.creditLimit} currency={acc.currency} />
                                      {creditUtilPct !== null
                                        ? ` (${formatPct(creditUtilPct, false, 1)} used)`
                                        : ''}
                                    </span>
                                  </>
                                ) : null}
                                {acc.apr !== null ? (
                                  <>
                                    <span>·</span>
                                    {acc.accountClass === 'credit' ||
                                    acc.accountClass === 'liability' ? (
                                      <Link
                                        to={buildPlannerHref({ focus: 'debt' })}
                                        className="accounts-meta-link tabular-nums"
                                        onClick={(e) => e.stopPropagation()}
                                        title="Model debt paydown in Planning Lab"
                                      >
                                        APR {formatPct(acc.apr, false, 2)}
                                      </Link>
                                    ) : (
                                      <span className="tabular-nums">
                                        {acc.accountClass === 'banking' ? 'Yield' : 'APR'}{' '}
                                        {formatPct(acc.apr, false, 2)}
                                      </span>
                                    )}
                                  </>
                                ) : null}
                                {acc.minimumPayment !== null ? (
                                  <>
                                    <span>·</span>
                                    <Link
                                      to={buildPlannerHref({ focus: 'debt' })}
                                      className="accounts-meta-link"
                                      onClick={(e) => e.stopPropagation()}
                                      title="Model debt paydown in Planning Lab"
                                    >
                                      Min payment{' '}
                                      <MoneyText
                                        amount={acc.minimumPayment}
                                        currency={acc.currency}
                                      />
                                    </Link>
                                  </>
                                ) : null}
                              </div>
                            </div>

                            <div className="accounts-row-right">
                              <Link
                                to={primaryHref}
                                className="accounts-row-balances accounts-row-link"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div className="accounts-row-cad">
                                  <MoneyText
                                    amount={acc.totalValueCad}
                                    currency="CAD"
                                    colorize={
                                      acc.accountClass === 'credit' ||
                                      acc.accountClass === 'liability'
                                    }
                                  />
                                </div>
                                {acc.currency !== 'CAD' && acc.accountClass !== 'investment' ? (
                                  <div className="accounts-row-native">
                                    <MoneyText
                                      amount={acc.balance}
                                      currency={acc.currency}
                                      showCurrencyCode
                                    />
                                  </div>
                                ) : acc.currency !== 'CAD' && acc.accountClass === 'investment' ? (
                                  <div className="accounts-row-native">
                                    USD account · converted at {effectiveFx.toFixed(3)}
                                  </div>
                                ) : null}
                              </Link>

                              <div
                                className="accounts-row-actions"
                                data-no-blur-gate="true"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <Link
                                  to={buildAccountsHref({ tab: 'import', accountId: acc.id })}
                                  className="btn btn-ghost btn-icon btn-sm"
                                  title={`Import CSV/OFX into ${acc.name}`}
                                  aria-label={`Import CSV for ${acc.name}`}
                                >
                                  <Upload size={15} />
                                </Link>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  title="Edit account"
                                  aria-label={`Edit ${acc.name}`}
                                  onClick={() => openEditAccountModal(acc)}
                                >
                                  <Pencil size={15} />
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  title={acc.isHidden ? 'Show account' : 'Hide account'}
                                  aria-label={acc.isHidden ? `Show ${acc.name}` : `Hide ${acc.name}`}
                                  onClick={() => void handleToggleHidden(acc)}
                                >
                                  {acc.isHidden ? <Eye size={15} /> : <EyeOff size={15} />}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  title="Delete account"
                                  aria-label={`Delete ${acc.name}`}
                                  onClick={() => setDeleteTarget(acc)}
                                >
                                  <Trash2 size={15} />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}

          {/* TFSA / RRSP / FHSA Contribution-Room Tracker */}
          <section id="registered-rooms" className="stack-md">
            <div className="row-between row-wrap">
              <div>
                <h2 className="section-heading">TFSA / RRSP / FHSA Contribution-Room Tracker</h2>
                <p className="card-subtitle">
                  Track CRA annual limits, carry-forward room, YTD contributions, and withdrawals
                </p>
              </div>

              <div className="row-sm">
                <label htmlFor="tax-year-select" className="field-label">
                  Tax Year
                </label>
                <select
                  id="tax-year-select"
                  className="select select-sm"
                  style={{ width: 98 }}
                  value={selectedTaxYear}
                  onChange={(e) => setSelectedTaxYear(Number(e.target.value))}
                >
                  {availableTaxYears.map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {!fhsaEligible ? (
              <div className="accounts-fhsa-note">
                <span>
                  <strong>FHSA</strong> tracking is currently hidden because First Home Savings
                  Account eligibility is turned off in Preferences.
                </span>
                <Link to={buildSettingsHref({ section: 'fhsa' })} className="inline-jump-link">
                  Enable FHSA in Settings →
                </Link>
              </div>
            ) : null}

            <div className="grid-3">
              {roomsForYear.map(({ meta, room, configured }) => {
                const isOver = room.ytdContributions > room.totalRoom;
                const fillClass = isOver
                  ? 'is-negative'
                  : room.utilizationPct >= 95
                    ? 'is-positive'
                    : room.utilizationPct >= 75
                      ? 'is-benchmark'
                      : '';
                const ytdMode = room.ytdMode === 'manual' ? 'manual' : 'auto';
                const hasAutoValue = typeof room.autoYtdContributions === 'number';
                return (
                  <div
                    key={meta.type}
                    id={`room-card-${meta.type}`}
                    className="accounts-room-card"
                  >
                    <div className="row-between">
                      <div className="stack-xs">
                        <div className="accounts-room-badges">
                          <span className="card-title">{meta.title}</span>
                          {!configured ? <StatusBadge tone="neutral" label="Default" /> : null}
                          <StatusBadge
                            tone={ytdMode === 'manual' ? 'warning' : 'positive'}
                            label={
                              ytdMode === 'manual' ? 'Manual override' : 'Auto from activities'
                            }
                            title={
                              ytdMode === 'manual'
                                ? 'Using manually entered YTD contribution total'
                                : 'Auto-summed from registered investment deposit activities'
                            }
                          />
                          {isOver ? <StatusBadge tone="negative" label="Over limit" /> : null}
                        </div>
                        <p className="text-muted" style={{ fontSize: '0.75rem' }}>
                          {meta.subtitle} · {room.taxYear}
                        </p>
                      </div>

                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => openEditRoomModal(room)}
                      >
                        <Pencil size={13} />
                        <span>Edit</span>
                      </button>
                    </div>

                    <div>
                      <div className="accounts-room-remaining">
                        <MoneyText amount={room.remainingRoom} currency="CAD" />
                      </div>
                      <div className="text-muted" style={{ fontSize: '0.78rem' }}>
                        remaining room ({formatPct(room.utilizationPct, false, 1)} utilized)
                      </div>
                    </div>

                    <div className="progress-track">
                      <div
                        className={`progress-fill ${fillClass}`}
                        style={{ width: `${Math.min(100, Math.max(0, room.utilizationPct))}%` }}
                      />
                    </div>

                    <div className="accounts-room-stats">
                      <div className="accounts-room-stat">
                        <span className="text-muted">Annual Limit</span>
                        <MoneyText amount={room.annualLimit} currency="CAD" />
                      </div>
                      <div className="accounts-room-stat">
                        <span className="text-muted">Carry-Forward</span>
                        <MoneyText amount={room.carryForwardRoom} currency="CAD" />
                      </div>
                      <div className="accounts-room-stat">
                        <span className="text-muted">YTD Contributions</span>
                        <MoneyText amount={room.ytdContributions} currency="CAD" />
                        {ytdMode === 'manual' && hasAutoValue ? (
                          <span className="accounts-ytd-auto-hint">
                            Auto: {formatCurrency(room.autoYtdContributions ?? 0, 'CAD')}
                          </span>
                        ) : null}
                      </div>
                      <div className="accounts-room-stat">
                        <span className="text-muted">YTD Withdrawals</span>
                        <MoneyText amount={room.ytdWithdrawals} currency="CAD" />
                      </div>
                    </div>

                    {room.notes ? (
                      <div className="text-secondary" style={{ fontSize: '0.75rem' }}>
                        {room.notes}
                      </div>
                    ) : null}

                    <div className="accounts-room-links">
                      <Link
                        to={buildInvestmentsHref({ tab: 'contribution', accountType: meta.type })}
                        className="inline-jump-link"
                      >
                        Contribution Tracker →
                      </Link>
                      <Link
                        to={buildPlannerHref({ focus: 'contributions' })}
                        className="inline-jump-link"
                      >
                        Plan Contributions →
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      ) : null}

      {/* TAB 2: LIVE SYNC ($0/MO CONNECTORS) */}
      {activeTab === 'sync' ? (
        <div className="stack-lg">
          {/* Connected Institutions List */}
          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Connected Institutions</h2>
                <p className="card-subtitle">
                  Active Plaid &amp; SnapTrade links in{' '}
                  {workspace === 'demo' ? 'Demo Mode' : 'My Real Data'}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void fetchAllData()}
              >
                <RefreshCw size={14} />
                <span>Refresh Status</span>
              </button>
            </div>

            <div className="card-body-flush">
              {autoSyncStatus ? (
                <div
                  className="row-between row-wrap"
                  style={{
                    padding: '10px 16px',
                    borderBottom: '1px solid var(--border-hairline)',
                    background: 'var(--bg-subtle)',
                    gap: '10px',
                  }}
                >
                  <div className="stack-xs" style={{ minWidth: 200 }}>
                    <div className="row-sm row-wrap">
                      <span style={{ fontWeight: 600, fontSize: '0.85rem' }}>
                        Automatic Background Sync
                      </span>
                      {workspace === 'demo' ? (
                        <StatusBadge
                          tone="neutral"
                          dot
                          label="Disabled in Demo"
                          to={buildSettingsHref({ section: 'workspace' })}
                          title="Switch to My Real Data in Settings to enable background sync"
                        />
                      ) : (
                        <StatusBadge
                          tone={autoSyncStatus.enabled ? 'positive' : 'neutral'}
                          dot
                          label={
                            autoSyncStatus.enabled
                              ? `Active · Every ${autoSyncStatus.intervalHours}h`
                              : 'Paused'
                          }
                        />
                      )}
                    </div>
                    <span className="text-muted" style={{ fontSize: '0.75rem' }}>
                      Last auto-sync:{' '}
                      {autoSyncStatus.lastRunAt
                        ? new Date(autoSyncStatus.lastRunAt).toLocaleString('en-CA')
                        : 'Not run yet'}
                      {autoSyncStatus.enabled && autoSyncStatus.nextRunAt && workspace !== 'demo'
                        ? ` · Next: ${new Date(autoSyncStatus.nextRunAt).toLocaleString('en-CA')}`
                        : ''}
                    </span>
                  </div>

                  <div className="row-sm row-wrap">
                    <select
                      aria-label="Automatic sync frequency"
                      className="select select-sm"
                      style={{ width: 112 }}
                      value={String(autoSyncStatus.intervalHours)}
                      disabled={updatingAutoSync || workspace === 'demo'}
                      onChange={(e) => void handleChangeAutoSyncInterval(Number(e.target.value))}
                    >
                      <option value="6">Every 6h</option>
                      <option value="12">Every 12h</option>
                      <option value="24">Every 24h</option>
                      {![6, 12, 24].includes(autoSyncStatus.intervalHours) ? (
                        <option value={String(autoSyncStatus.intervalHours)}>
                          Every {autoSyncStatus.intervalHours}h
                        </option>
                      ) : null}
                    </select>

                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={updatingAutoSync || workspace === 'demo'}
                      onClick={() => void handleToggleAutoSync()}
                    >
                      <span>{autoSyncStatus.enabled ? 'Pause Auto-Sync' : 'Enable Auto-Sync'}</span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={
                        runningAutoSync ||
                        workspace === 'demo' ||
                        (autoSyncStatus.eligibleConnections === 0 && connections.length === 0)
                      }
                      onClick={() => void handleRunAutoSyncNow()}
                    >
                      <RefreshCw size={14} />
                      <span>{runningAutoSync ? 'Syncing All…' : 'Sync All Now'}</span>
                    </button>
                  </div>
                </div>
              ) : null}

              {connections.length > 0 || syncStatusFilter || syncProviderFilter ? (
                <div className="sync-status-filter-bar">
                  <div className="sync-status-filter-pills" role="group" aria-label="Filter connections by status">
                    {(
                      [
                        { value: null, label: `All (${connections.length})` },
                        {
                          value: 'connected' as ConnectionStatus,
                          label: `Connected (${connections.filter((c) => c.status === 'connected').length})`,
                        },
                        {
                          value: 'needs_reauth' as ConnectionStatus,
                          label: `Needs 2FA (${connections.filter((c) => c.status === 'needs_reauth').length})`,
                        },
                        {
                          value: 'error' as ConnectionStatus,
                          label: `Error (${connections.filter((c) => c.status === 'error').length})`,
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value ?? 'all'}
                        type="button"
                        className={`btn btn-sm ${
                          syncStatusFilter === opt.value ? 'btn-secondary' : 'btn-ghost'
                        }`}
                        onClick={() => handleSetSyncStatusFilter(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                    {syncProviderFilter ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        onClick={() => {
                          const next = new URLSearchParams(searchParams);
                          next.delete('provider');
                          setSearchParams(next, { replace: true });
                        }}
                      >
                        <span>
                          Provider: {syncProviderFilter === 'plaid' ? 'Plaid' : 'SnapTrade'}
                        </span>
                        <X size={13} />
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {connections.length === 0 ? (
                <EmptyState
                  compact
                  icon={<Link2 size={20} />}
                  title="No institutions connected yet"
                  description="Save your free Plaid Trial or SnapTrade Personal keys below to connect National Bank of Canada or NBDB at $0/mo."
                />
              ) : filteredConnections.length === 0 ? (
                <EmptyState
                  compact
                  icon={<Link2 size={20} />}
                  title="No connections match the active filter"
                  description="Clear the active status or provider filter to view all connected institutions."
                  action={
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        const next = new URLSearchParams(searchParams);
                        next.delete('status');
                        next.delete('provider');
                        setSearchParams(next, { replace: true });
                      }}
                    >
                      Show All Connections
                    </button>
                  }
                />
              ) : (
                filteredConnections.map((conn) => {
                  const meta = connectionStatusMeta(conn.status);
                  const isSyncing = syncingConnId === conn.id;
                  const isHighlighted = focusedConnectionId === conn.id;
                  const providerHref =
                    conn.provider === 'plaid' ? buildBankingHref() : buildInvestmentsHref();
                  const connAccountsHref = buildAccountsHref({
                    tab: 'accounts',
                    connectionId: conn.id,
                  });
                  const connPortalLinks = resolveInstitutionLinks(
                    [
                      {
                        id: conn.id,
                        workspace: conn.workspace,
                        connectionId: conn.id,
                        externalAccountId: null,
                        institution: conn.institutionName,
                        name: conn.institutionName,
                        mask: null,
                        accountClass: conn.provider === 'plaid' ? 'banking' : 'investment',
                        subtype: conn.provider === 'plaid' ? 'chequing' : 'non_reg',
                        currency: 'CAD',
                        balance: 0,
                        creditLimit: null,
                        apr: null,
                        minimumPayment: null,
                        isHidden: false,
                        source: conn.provider,
                        lastSyncedAt: conn.lastSyncAt,
                        createdAt: conn.createdAt,
                        updatedAt: conn.updatedAt,
                        holdingsValueCad: 0,
                        cashBalanceCad: 0,
                        totalValueCad: 0,
                      },
                    ],
                    conn.provider === 'plaid' ? 'bank' : 'brokerage',
                  );
                  return (
                    <div
                      key={conn.id}
                      id={`sync-conn-${conn.id}`}
                      className={`sync-conn-row${isHighlighted ? ' sync-conn-row--highlight' : ''}`}
                    >
                      <div className="stack-xs" style={{ minWidth: 0, flex: 1 }}>
                        <div className="row-sm row-wrap">
                          <Link
                            to={providerHref}
                            className="accounts-row-link"
                            style={{ fontWeight: 600, fontSize: '0.95rem' }}
                          >
                            {conn.institutionName}
                          </Link>
                          <StatusBadge
                            tone="neutral"
                            label={conn.provider === 'plaid' ? 'Plaid' : 'SnapTrade'}
                            to={providerHref}
                            title={
                              conn.provider === 'plaid'
                                ? 'Open Banking view'
                                : 'Open Investments view'
                            }
                          />
                          <StatusBadge tone={meta.tone} dot label={meta.label} />
                        </div>

                        <div className="text-secondary" style={{ fontSize: '0.8rem' }}>
                          <Link to={connAccountsHref} className="accounts-inline-link">
                            {conn.accountCount}{' '}
                            {conn.accountCount === 1 ? 'linked account' : 'linked accounts'}
                          </Link>{' '}
                          · Last synced:{' '}
                          {conn.lastSyncAt
                            ? new Date(conn.lastSyncAt).toLocaleString('en-CA')
                            : 'Never'}
                        </div>

                        {conn.lastError ? (
                          <div className="text-negative" style={{ fontSize: '0.8rem' }}>
                            {conn.lastError}
                          </div>
                        ) : null}
                      </div>

                      <div className="row-sm row-wrap">
                        <InstitutionLinkButton
                          size="sm"
                          links={connPortalLinks}
                          fallbackLabel="Portal"
                        />

                        {conn.provider === 'plaid' ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void handleCreatePlaidLinkToken('update', conn.id)}
                            disabled={creatingPlaidToken !== null}
                          >
                            <KeyRound size={14} />
                            <span>Reconnect (Update Mode)</span>
                          </button>
                        ) : null}

                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void handleSyncConnection(conn)}
                          disabled={isSyncing}
                        >
                          <RefreshCw size={14} />
                          <span>{isSyncing ? 'Syncing…' : 'Sync Now'}</span>
                        </button>

                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => setDisconnectTarget(conn)}
                        >
                          <Unplug size={14} />
                          <span>Disconnect</span>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* 2-Column Guided Setup Cards */}
          <div className="grid-2">
            {/* Plaid Trial Card */}
            <section id="sync-plaid-card" className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Plaid Trial: National Bank (NBC)</h2>
                  <p className="card-subtitle">$0/mo · Banking, Chequing, HISA &amp; Mastercard</p>
                </div>
                <StatusBadge
                  tone={credentials?.plaidConfigured ? 'positive' : 'neutral'}
                  dot
                  label={
                    credentials?.plaidConfigured
                      ? `Configured (${credentials.plaidEnv})`
                      : 'Not Configured'
                  }
                />
              </div>

              <div className="card-body stack-md">
                <div className="sync-steps-list">
                  <div className="sync-step-item">
                    <span className="sync-step-num">1</span>
                    <span>
                      Create a free Plaid account (Sandbox or Limited Production,{' '}
                      <strong>10-Item lifetime cap</strong>) and generate your Client ID &amp;
                      Secret.
                    </span>
                  </div>
                  <div className="sync-step-item">
                    <span className="sync-step-num">2</span>
                    <span>
                      Save your credentials locally. Secrets are encrypted with AES-256-GCM before
                      hitting SQLite.
                    </span>
                  </div>
                  <div className="sync-step-item">
                    <span className="sync-step-num">3</span>
                    <span>
                      Pair your bank once via <strong>Connect Bank</strong>, then use{' '}
                      <strong>Reconnect (Update Mode)</strong> whenever 2FA expires.
                    </span>
                  </div>
                </div>

                <div className="sync-callout">
                  <strong>10-Item Cap Protection:</strong> Update Mode creates a link token with your
                  existing <code>access_token</code> and omits <code>products</code>, refreshing
                  National Bank 2FA without burning another Item from your lifetime Trial quota.
                </div>

                <form onSubmit={handleSavePlaidCreds} className="stack-sm">
                  <div className="row-between">
                    <span className="micro-label">Local Plaid Credentials</span>
                    {credentials?.plaidClientIdMasked ? (
                      <span className="text-muted font-mono" style={{ fontSize: '0.75rem' }}>
                        Saved ID: {credentials.plaidClientIdMasked}
                      </span>
                    ) : null}
                  </div>

                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor="plaid-client-id" className="field-label">
                        Plaid Client ID
                      </label>
                      <input
                        id="plaid-client-id"
                        className="input input-sm font-mono"
                        value={plaidClientIdInput}
                        onChange={(e) => setPlaidClientIdInput(e.target.value)}
                        placeholder={credentials?.plaidClientIdMasked ?? 'client_id'}
                      />
                    </div>

                    <div className="field">
                      <label htmlFor="plaid-secret" className="field-label">
                        Plaid Secret
                      </label>
                      <input
                        id="plaid-secret"
                        type="password"
                        className="input input-sm font-mono"
                        value={plaidSecretInput}
                        onChange={(e) => setPlaidSecretInput(e.target.value)}
                        placeholder={credentials?.plaidConfigured ? '••••••••••••' : 'secret'}
                      />
                    </div>
                  </div>

                  <div className="row-between row-wrap">
                    <div className="row-sm">
                      <label htmlFor="plaid-env" className="field-label">
                        Environment
                      </label>
                      <select
                        id="plaid-env"
                        className="select select-sm"
                        style={{ width: 138 }}
                        value={plaidEnvInput}
                        onChange={(e) =>
                          setPlaidEnvInput(
                            e.target.value as 'sandbox' | 'development' | 'production',
                          )
                        }
                      >
                        <option value="sandbox">sandbox</option>
                        <option value="development">development</option>
                        <option value="production">production</option>
                      </select>
                    </div>

                    <button
                      type="submit"
                      className="btn btn-secondary btn-sm"
                      disabled={savingPlaidCreds}
                    >
                      <ShieldCheck size={14} />
                      <span>{savingPlaidCreds ? 'Saving…' : 'Save Plaid Keys'}</span>
                    </button>
                  </div>
                </form>

                <hr className="section-divider" />

                <div className="stack-sm">
                  <div className="row row-wrap">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void handleCreatePlaidLinkToken('connect')}
                      disabled={creatingPlaidToken !== null || launchingPlaidLink}
                    >
                      <Link2 size={14} />
                      <span>
                        {creatingPlaidToken === 'connect' || launchingPlaidLink
                          ? 'Opening…'
                          : 'Connect Bank'}
                      </span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handleCreatePlaidLinkToken('update')}
                      disabled={creatingPlaidToken !== null || plaidConnections.length === 0}
                      title={
                        plaidConnections.length === 0
                          ? 'Connect an institution first to use Update Mode'
                          : 'Refresh 2FA without creating a new Item'
                      }
                    >
                      <KeyRound size={14} />
                      <span>
                        {creatingPlaidToken === 'update'
                          ? 'Generating…'
                          : 'Reconnect (Plaid Update Mode)'}
                      </span>
                    </button>
                  </div>

                  {plaidConnections.length > 1 ? (
                    <div className="field">
                      <label htmlFor="plaid-update-conn" className="field-label">
                        Target connection for Update Mode
                      </label>
                      <select
                        id="plaid-update-conn"
                        className="select select-sm"
                        value={selectedUpdateConnId}
                        onChange={(e) => setSelectedUpdateConnId(e.target.value)}
                      >
                        {plaidConnections.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.institutionName} ({c.status})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}

                  {plaidTokenSession ? (
                    <div className="sync-token-panel">
                      <div className="row-between row-wrap">
                        <StatusBadge
                          tone="benchmark"
                          label={`Link Token (${plaidTokenSession.token.mode.toUpperCase()})`}
                        />
                        <span className="text-muted" style={{ fontSize: '0.75rem' }}>
                          Expires{' '}
                          {new Date(plaidTokenSession.token.expiration).toLocaleTimeString('en-CA')}
                        </span>
                      </div>

                      <div className="sync-token-code">{plaidTokenSession.token.linkToken}</div>

                      <div className="row row-wrap">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void handleLaunchPlaidLink()}
                          disabled={launchingPlaidLink}
                        >
                          <ExternalLink size={14} />
                          <span>
                            {launchingPlaidLink ? 'Opening Plaid Link…' : 'Launch Plaid Link UI'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() =>
                            void handleCopyText(
                              plaidTokenSession.token.linkToken,
                              'Plaid Link token',
                            )
                          }
                        >
                          <Copy size={14} />
                          <span>Copy Token</span>
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* Sandbox / Direct Token Exchange Testing */}
                  <form onSubmit={handleExchangePublicToken} className="subtle-panel stack-sm">
                    <span className="micro-label">Sandbox / Public Token Exchange</span>
                    <div className="field">
                      <label htmlFor="plaid-public-token" className="field-label">
                        Public Token
                      </label>
                      <input
                        id="plaid-public-token"
                        className="input input-sm font-mono"
                        value={publicTokenInput}
                        onChange={(e) => setPublicTokenInput(e.target.value)}
                        placeholder="public-sandbox-..."
                      />
                    </div>
                    <div className="grid-2">
                      <div className="field">
                        <label htmlFor="plaid-inst-name" className="field-label">
                          Institution Name
                        </label>
                        <input
                          id="plaid-inst-name"
                          className="input input-sm"
                          value={exchangeInstName}
                          onChange={(e) => setExchangeInstName(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="plaid-inst-id" className="field-label">
                          Institution ID (optional)
                        </label>
                        <input
                          id="plaid-inst-id"
                          className="input input-sm font-mono"
                          value={exchangeInstId}
                          onChange={(e) => setExchangeInstId(e.target.value)}
                          placeholder="ins_nbc_ca"
                        />
                      </div>
                    </div>
                    <div className="row-between">
                      <span className="field-hint">
                        Exchanges token and immediately syncs accounts &amp; transactions.
                      </span>
                      <button
                        type="submit"
                        className="btn btn-secondary btn-sm"
                        disabled={exchangingToken}
                      >
                        {exchangingToken ? 'Exchanging…' : 'Exchange & Sync'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            </section>

            {/* SnapTrade Card */}
            <section id="sync-snaptrade-card" className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">SnapTrade: NBDB Brokerage</h2>
                  <p className="card-subtitle">$0/mo Build / Personal · TFSA, RRSP, FHSA &amp; Non-Reg</p>
                </div>
                <StatusBadge
                  tone={credentials?.snaptradeConfigured ? 'positive' : 'neutral'}
                  dot
                  label={credentials?.snaptradeConfigured ? 'Configured' : 'Not Configured'}
                />
              </div>

              <div className="card-body stack-md">
                <div className="sync-steps-list">
                  <div className="sync-step-item">
                    <span className="sync-step-num">1</span>
                    <span>
                      Register on SnapTrade (<strong>Build / Personal $0/mo</strong>) to obtain your
                      Client ID and Consumer Key.
                    </span>
                  </div>
                  <div className="sync-step-item">
                    <span className="sync-step-num">2</span>
                    <span>
                      Save keys below. Meridian signs every SnapTrade API call locally using
                      HMAC-SHA256.
                    </span>
                  </div>
                  <div className="sync-step-item">
                    <span className="sync-step-num">3</span>
                    <span>
                      Launch the 2FA Connection Portal to complete National Bank&apos;s Okta OTP,
                      then click <strong>Sync NBDB</strong>.
                    </span>
                  </div>
                </div>

                <div className="sync-callout">
                  <strong>NBDB Okta OTP &amp; $0 Live Quotes:</strong> National Bank Direct
                  Brokerage requires an Okta email/SMS OTP when establishing or re-authorizing a
                  session. Between manual syncs, Meridian automatically updates ETF/stock quotes and
                  Bank of Canada FX rates at $0/mo.
                </div>

                <form onSubmit={handleSaveSnapCreds} className="stack-sm">
                  <div className="row-between">
                    <span className="micro-label">Local SnapTrade Credentials</span>
                    {credentials?.snaptradeClientIdMasked ? (
                      <span className="text-muted font-mono" style={{ fontSize: '0.75rem' }}>
                        Saved ID: {credentials.snaptradeClientIdMasked}
                      </span>
                    ) : null}
                  </div>

                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor="snap-client-id" className="field-label">
                        SnapTrade Client ID
                      </label>
                      <input
                        id="snap-client-id"
                        className="input input-sm font-mono"
                        value={snapClientIdInput}
                        onChange={(e) => setSnapClientIdInput(e.target.value)}
                        placeholder={credentials?.snaptradeClientIdMasked ?? 'clientId'}
                      />
                    </div>

                    <div className="field">
                      <label htmlFor="snap-consumer-key" className="field-label">
                        Consumer Key
                      </label>
                      <input
                        id="snap-consumer-key"
                        type="password"
                        className="input input-sm font-mono"
                        value={snapConsumerKeyInput}
                        onChange={(e) => setSnapConsumerKeyInput(e.target.value)}
                        placeholder={
                          credentials?.snaptradeConfigured ? '••••••••••••' : 'consumerKey'
                        }
                      />
                    </div>
                  </div>

                  <div className="row-between">
                    <Link
                      to={buildSettingsHref({ section: 'security' })}
                      className="field-hint accounts-inline-link"
                      title="Open Security & Vault settings"
                    >
                      Vault key:{' '}
                      {credentials?.vaultKeyPresent ? 'Active (AES-256-GCM)' : 'Auto-managed'}
                    </Link>
                    <button
                      type="submit"
                      className="btn btn-secondary btn-sm"
                      disabled={savingSnapCreds}
                    >
                      <ShieldCheck size={14} />
                      <span>{savingSnapCreds ? 'Saving…' : 'Save SnapTrade Keys'}</span>
                    </button>
                  </div>
                </form>

                <hr className="section-divider" />

                <div className="stack-sm">
                  <div className="field">
                    <label htmlFor="snap-broker" className="field-label">
                      Brokerage Portal Target
                    </label>
                    <select
                      id="snap-broker"
                      className="select select-sm"
                      value={snapBrokerInput}
                      onChange={(e) => setSnapBrokerInput(e.target.value)}
                    >
                      <option value="NATIONAL-BANK-DIRECT-BROKERAGE">
                        National Bank Direct Brokerage (NBDB)
                      </option>
                      <option value="ALL">All Supported Canadian Brokerages</option>
                    </select>
                  </div>

                  <div className="row row-wrap">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void handleCreateSnapTradePortal()}
                      disabled={creatingSnapUrl}
                    >
                      <ExternalLink size={14} />
                      <span>
                        {creatingSnapUrl ? 'Creating Portal…' : 'Connect NBDB (2FA Portal)'}
                      </span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handleSyncSnapTradeDirect()}
                      disabled={syncingConnId === 'snaptrade-direct'}
                    >
                      <RefreshCw size={14} />
                      <span>
                        {syncingConnId === 'snaptrade-direct'
                          ? 'Syncing NBDB…'
                          : 'Sync NBDB Holdings'}
                      </span>
                    </button>
                  </div>

                  {snapPortalUrl ? (
                    <div className="sync-token-panel">
                      <div className="row-between">
                        <StatusBadge tone="positive" label="2FA Connection Portal Ready" />
                      </div>
                      <div className="sync-token-code">{snapPortalUrl}</div>
                      <div className="row row-wrap">
                        <a
                          href={snapPortalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-primary btn-sm"
                        >
                          <ExternalLink size={14} />
                          <span>Open SnapTrade 2FA Portal</span>
                        </a>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() =>
                            void handleCopyText(snapPortalUrl, 'SnapTrade portal URL')
                          }
                        >
                          <Copy size={14} />
                          <span>Copy URL</span>
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            </section>
          </div>
        </div>
      ) : null}

      {/* TAB 3: STATEMENT IMPORTER */}
      {activeTab === 'import' ? (
        <div className="stack-lg">
          {lastImportReceipt ? (
            <div className="card import-receipt-card">
              <div className="card-body stack-md">
                <div className="row-between row-wrap">
                  <div className="row-sm row-wrap">
                    <StatusBadge tone="positive" dot label="Import Complete" />
                    <span style={{ fontSize: '0.9rem', fontWeight: 500 }}>
                      Imported{' '}
                      <strong className="tabular-nums">
                        {lastImportReceipt.importedTransactions}
                      </strong>{' '}
                      transactions and{' '}
                      <strong className="tabular-nums">
                        {lastImportReceipt.importedActivities}
                      </strong>{' '}
                      investment activities ({lastImportReceipt.skippedDuplicates} duplicates
                      skipped).
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setLastImportReceipt(null)}
                  >
                    Dismiss
                  </button>
                </div>

                <div className="import-receipt-actions">
                  {lastImportReceipt.importedTransactions > 0 ||
                  lastImportReceipt.importedActivities === 0 ? (
                    <Link
                      to={buildTransactionsHref({
                        accountId: receiptAccountId || undefined,
                        importBatchId: lastImportReceipt.importBatchId,
                        from: lastImportReceipt.dateRange?.from,
                        to: lastImportReceipt.dateRange?.to,
                      })}
                      className="btn btn-primary btn-sm import-view-tx-btn"
                    >
                      <span>View Imported Transactions</span>
                      <ArrowRight size={14} />
                    </Link>
                  ) : null}

                  <Link
                    to={buildTransactionsHref({ review: true })}
                    className="btn btn-secondary btn-sm"
                  >
                    <span>Review New Items</span>
                  </Link>

                  {lastImportReceipt.importedActivities > 0 ? (
                    <Link
                      to={buildInvestmentsHref({
                        tab: 'activity',
                        activityAccountId: receiptAccountId || undefined,
                      })}
                      className="btn btn-secondary btn-sm"
                    >
                      <span>View Investment Activity</span>
                    </Link>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">NBC &amp; NBDB Statement Importer</h2>
                <p className="card-subtitle">
                  Supports National Bank CSV/OFX/QFX and NBDB 15-Column Activity CSVs (English &amp;
                  French) with deterministic duplicate detection
                </p>
              </div>
              {importFileName ? <StatusBadge tone="benchmark" label={importFileName} /> : null}
            </div>

            <div className="card-body stack-md">
              <div
                className={`import-dropzone ${isDragOver ? 'is-dragover' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={(e) => void handleDrop(e)}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.ofx,.qfx,.txt"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFileSelected(f);
                  }}
                />
                <div className="import-dropzone-icon">
                  <Upload size={20} />
                </div>
                <div style={{ fontWeight: 600 }}>
                  Drop your .csv, .ofx, or .qfx statement here, or click to browse
                </div>
                <div className="text-muted" style={{ fontSize: '0.8125rem' }}>
                  Automatic UTF-8 &amp; Windows-1252 (French accents) decoding · Zero files leave
                  your local machine
                </div>
              </div>

              <div className="field">
                <div className="row-between">
                  <label htmlFor="import-raw-text" className="field-label">
                    Or paste raw CSV / OFX content directly
                  </label>
                  {importContent ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setImportContent('');
                        setImportFileName('');
                        setPreviewResult(null);
                        setPreviewRows([]);
                      }}
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
                <textarea
                  id="import-raw-text"
                  className="textarea font-mono"
                  style={{ fontSize: '0.78rem', minHeight: 110 }}
                  value={importContent}
                  onChange={(e) => {
                    setImportContent(e.target.value);
                    setPreviewResult(null);
                    setPreviewRows([]);
                  }}
                  placeholder="Paste National Bank CSV (Date;Description;Retrait;Dépôt;Solde), OFX/QFX, or NBDB 15-col Activity CSV..."
                />
              </div>

              <div className="grid-2">
                <div className="field">
                  <label htmlFor="import-source-type" className="field-label">
                    Statement Format
                  </label>
                  <select
                    id="import-source-type"
                    className="select"
                    value={importSource}
                    onChange={(e) => {
                      const nextSource = e.target.value as ImportSourceOption;
                      setImportSource(nextSource);
                      lastAppliedSourceRef.current = nextSource === 'auto' ? null : nextSource;
                      const next = new URLSearchParams(searchParams);
                      if (nextSource === 'auto') {
                        next.delete('source');
                      } else {
                        next.set('source', nextSource);
                      }
                      setSearchParams(next, { replace: true });
                    }}
                  >
                    <option value="auto">Auto-detect (Recommended)</option>
                    <option value="nbc_csv">National Bank (CSV)</option>
                    <option value="nbc_ofx">National Bank (OFX / QFX)</option>
                    <option value="nbdb_csv">NBDB 15-Col Activity CSV (EN/FR)</option>
                    <option value="generic_csv">Generic CSV</option>
                  </select>
                </div>

                <div
                  className={`field import-account-field${
                    paramImportAccountId && importAccountId === paramImportAccountId
                      ? ' is-preselected'
                      : ''
                  }`}
                >
                  <label htmlFor="import-target-account" className="field-label">
                    Target Account
                    {paramImportAccountId && importAccountId === paramImportAccountId ? (
                      <span className="import-preselect-pill">Preselected</span>
                    ) : null}
                  </label>
                  <div className="row-sm">
                    <select
                      id="import-target-account"
                      className="select"
                      value={importAccountId}
                      onChange={(e) => {
                        const nextAccId = e.target.value;
                        setImportAccountId(nextAccId);
                        lastAppliedImportAccRef.current = nextAccId || null;
                        const next = new URLSearchParams(searchParams);
                        if (nextAccId) {
                          next.set('accountId', nextAccId);
                        } else {
                          next.delete('accountId');
                        }
                        setSearchParams(next, { replace: true });
                      }}
                    >
                      {accounts.length === 0 ? (
                        <option value="">No accounts: create one first</option>
                      ) : (
                        accounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name} ({acc.institution} · {acc.currency})
                          </option>
                        ))
                      )}
                    </select>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => openAddAccountModal(true)}
                      title="Create a new target account"
                    >
                      <Plus size={15} />
                      <span>New</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="row-between row-wrap">
                <span className="field-hint">
                  <Link
                    to={buildTransactionsHref({ rules: true })}
                    className="accounts-inline-link"
                  >
                    Rules in Transactions
                  </Link>{' '}
                  &amp; transfer detection are automatically applied during preview and confirm.
                </span>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handlePreviewImport()}
                  disabled={previewLoading || !importContent.trim()}
                >
                  <FileText size={15} />
                  <span>{previewLoading ? 'Parsing…' : 'Preview Import'}</span>
                </button>
              </div>
            </div>
          </section>

          {/* Interactive Preview Table */}
          {previewResult ? (
            <section className="card">
              <div className="card-header">
                <div className="stack-xs">
                  <div className="row-sm row-wrap">
                    <h2 className="card-title">Import Preview</h2>
                    <StatusBadge tone="benchmark" label={previewResult.detectedFormatLabel} />
                    <StatusBadge tone="neutral" label={`${previewResult.totalRows} rows`} />
                    {previewResult.duplicateCount > 0 ? (
                      <StatusBadge
                        tone="warning"
                        label={`${previewResult.duplicateCount} duplicates detected`}
                      />
                    ) : (
                      <StatusBadge tone="positive" label="0 duplicates" />
                    )}
                  </div>
                  <p className="card-subtitle">
                    Review categorized rows before writing to SQLite. Duplicates are safely skipped
                    by default.
                  </p>
                </div>

                <div className="row-sm row-wrap">
                  <label className="checkbox-row" style={{ fontSize: '0.8125rem' }}>
                    <input
                      type="checkbox"
                      checked={skipDuplicates}
                      onChange={(e) => setSkipDuplicates(e.target.checked)}
                    />
                    <span>Skip duplicates</span>
                  </label>

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => selectAllNonDup(true)}
                  >
                    Select All New
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => selectAllNonDup(false)}
                  >
                    Deselect All
                  </button>
                </div>
              </div>

              <div className="card-body stack-md">
                {previewResult.warnings.length > 0 ? (
                  <div className="import-warnings-box stack-xs">
                    <div className="row-sm" style={{ fontWeight: 600 }}>
                      <AlertTriangle size={14} className="text-warning" />
                      <span>Parser Notes ({previewResult.warnings.length})</span>
                    </div>
                    {previewResult.warnings.map((w, idx) => (
                      <div key={idx} style={{ fontSize: '0.78rem' }}>
                        {w}
                      </div>
                    ))}
                  </div>
                ) : null}

                {previewRows.length === 0 ? (
                  <EmptyState
                    compact
                    title="No rows parsed"
                    description="Try selecting a specific Statement Format above or inspect the raw delimiter/headers."
                  />
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th style={{ width: 38 }}>Use</th>
                          <th>Date</th>
                          <th>
                            {previewResult.sourceType === 'nbdb_csv'
                              ? 'Activity / Symbol'
                              : 'Merchant & Description'}
                          </th>
                          <th>Category</th>
                          <th className="num">Amount</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previewRows.map((row) => {
                          const willSkipDup = row.isDuplicate && skipDuplicates;
                          return (
                            <tr
                              key={row.rowIndex}
                              className={willSkipDup ? 'import-preview-row-dup' : ''}
                            >
                              <td>
                                <input
                                  type="checkbox"
                                  checked={willSkipDup ? false : row.selected}
                                  disabled={willSkipDup}
                                  onChange={() => toggleImportRow(row.rowIndex)}
                                  aria-label={`Include row ${row.rowIndex}`}
                                />
                              </td>
                              <td className="tabular-nums" style={{ whiteSpace: 'nowrap' }}>
                                {formatDate(row.date, 'iso')}
                              </td>
                              <td>
                                <div style={{ fontWeight: 500 }}>
                                  {previewResult.sourceType === 'nbdb_csv' && row.symbol ? (
                                    <>
                                      <Link
                                        to={buildStocksHref({ symbol: row.symbol })}
                                        className="accounts-symbol-link"
                                      >
                                        {row.symbol}
                                      </Link>{' '}
                                      · {(row.activityType ?? 'trade').toUpperCase()}
                                    </>
                                  ) : (
                                    row.merchant || row.description
                                  )}
                                </div>
                                <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                                  {row.description}
                                  {row.quantity != null && row.price != null ? (
                                    <>
                                      {' · '}
                                      <span className="tabular-nums">{row.quantity}</span> @{' '}
                                      <MoneyText amount={row.price} currency={row.currency} />
                                    </>
                                  ) : null}
                                </div>
                              </td>
                              <td>
                                <StatusBadge
                                  tone={row.isTransfer ? 'neutral' : 'benchmark'}
                                  label={`${row.category} (${getBucketLabel(row.bucket)})`}
                                />
                              </td>
                              <td className="num">
                                <MoneyText
                                  amount={row.amount}
                                  currency={row.currency}
                                  signed
                                  colorize={!row.isTransfer}
                                />
                              </td>
                              <td>
                                {row.isDuplicate ? (
                                  row.duplicateOfId ? (
                                    <StatusBadge
                                      tone="warning"
                                      label="Duplicate"
                                      to={buildTransactionHref({
                                        id: row.duplicateOfId,
                                        date: row.date,
                                        isTransfer: row.isTransfer,
                                      })}
                                      title="View existing matching transaction"
                                    />
                                  ) : (
                                    <StatusBadge tone="warning" label="Duplicate" />
                                  )
                                ) : (
                                  <StatusBadge tone="positive" label="New" />
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="row-between row-wrap">
                  <span className="text-secondary" style={{ fontSize: '0.84rem' }}>
                    Ready to import{' '}
                    <strong className="tabular-nums">{effectiveSelectedCount}</strong> of{' '}
                    {previewResult.totalRows} rows into{' '}
                    <strong>
                      {accounts.find((a) => a.id === importAccountId)?.name ??
                        'No account selected'}
                    </strong>
                  </span>

                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleConfirmImport()}
                    disabled={confirmingImport || effectiveSelectedCount === 0 || !importAccountId}
                  >
                    <Check size={15} />
                    <span>
                      {confirmingImport
                        ? 'Importing…'
                        : `Confirm Import (${effectiveSelectedCount})`}
                    </span>
                  </button>
                </div>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {/* ADD / EDIT ACCOUNT MODAL */}
      <Modal
        open={accountModalOpen}
        onClose={() => setAccountModalOpen(false)}
        title={editingAccount ? `Edit ${editingAccount.name}` : 'Add Account'}
        subtitle={
          editingAccount
            ? 'Update balance, institution details, or credit terms'
            : 'Create a banking, credit card, NBDB investment, loan, or custom asset account'
        }
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setAccountModalOpen(false)}
              disabled={savingAccount}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="accounts-upsert-form"
              className="btn btn-primary"
              disabled={savingAccount}
            >
              {savingAccount ? 'Saving…' : editingAccount ? 'Save Changes' : 'Create Account'}
            </button>
          </>
        }
      >
        <form id="accounts-upsert-form" onSubmit={handleSaveAccount} className="stack-md">
          <div className="grid-2">
            <div className="field">
              <label htmlFor="acc-institution" className="field-label">
                Institution
              </label>
              <input
                id="acc-institution"
                className="input"
                value={accInstitution}
                onChange={(e) => setAccInstitution(e.target.value)}
                placeholder="National Bank of Canada"
                required
              />
            </div>

            <div className="field">
              <label htmlFor="acc-name" className="field-label">
                Account Name
              </label>
              <input
                id="acc-name"
                className="input"
                value={accName}
                onChange={(e) => setAccName(e.target.value)}
                placeholder="National Bank Chequing"
                required
              />
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="acc-class" className="field-label">
                Account Class
              </label>
              <select
                id="acc-class"
                className="select"
                value={accClass}
                onChange={(e) => {
                  const next = e.target.value as AccountClass;
                  setAccClass(next);
                  setAccSubtype(DEFAULT_SUBTYPE_BY_CLASS[next]);
                }}
              >
                <option value="banking">Banking</option>
                <option value="credit">Credit Cards</option>
                <option value="investment">Investments &amp; NBDB</option>
                <option value="liability">Loans &amp; Liabilities</option>
                <option value="asset">Custom Assets</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="acc-subtype" className="field-label">
                Subtype
              </label>
              <select
                id="acc-subtype"
                className="select"
                value={accSubtype}
                onChange={(e) => setAccSubtype(e.target.value as AccountSubtype)}
              >
                {SUBTYPES_BY_CLASS[accClass].map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid-3">
            <div className="field">
              <label htmlFor="acc-currency" className="field-label">
                Currency
              </label>
              <select
                id="acc-currency"
                className="select"
                value={accCurrency}
                onChange={(e) => setAccCurrency(e.target.value as Currency)}
              >
                <option value="CAD">CAD</option>
                <option value="USD">USD</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="acc-balance" className="field-label">
                {accClass === 'investment' ? 'Uninvested Cash' : 'Current Balance'}
              </label>
              <input
                id="acc-balance"
                type="number"
                step="0.01"
                className="input tabular-nums"
                value={accBalance}
                onChange={(e) => setAccBalance(e.target.value)}
                placeholder={
                  accClass === 'credit' || accClass === 'liability' ? '-1640.00' : '2500.00'
                }
                required
              />
            </div>

            <div className="field">
              <label htmlFor="acc-mask" className="field-label">
                Mask / Last 4
              </label>
              <input
                id="acc-mask"
                className="input font-mono"
                maxLength={8}
                value={accMask}
                onChange={(e) => setAccMask(e.target.value)}
                placeholder="4821"
              />
            </div>
          </div>

          {accClass === 'credit' || accClass === 'liability' || accClass === 'banking' ? (
            <div className="grid-3">
              {accClass === 'credit' ? (
                <div className="field">
                  <label htmlFor="acc-limit" className="field-label">
                    Credit Limit
                  </label>
                  <input
                    id="acc-limit"
                    type="number"
                    step="0.01"
                    className="input tabular-nums"
                    value={accCreditLimit}
                    onChange={(e) => setAccCreditLimit(e.target.value)}
                    placeholder="12000"
                  />
                </div>
              ) : null}

              <div className="field">
                <label htmlFor="acc-apr" className="field-label">
                  {accClass === 'banking' ? 'Interest Yield (%)' : 'APR (%)'}
                </label>
                <input
                  id="acc-apr"
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  className="input tabular-nums"
                  value={accApr}
                  onChange={(e) => setAccApr(e.target.value)}
                  placeholder={accClass === 'banking' ? '3.75' : '20.99'}
                />
              </div>

              {accClass === 'credit' || accClass === 'liability' ? (
                <div className="field">
                  <label htmlFor="acc-min-pay" className="field-label">
                    Min Payment
                  </label>
                  <input
                    id="acc-min-pay"
                    type="number"
                    step="0.01"
                    min="0"
                    className="input tabular-nums"
                    value={accMinPayment}
                    onChange={(e) => setAccMinPayment(e.target.value)}
                    placeholder="385"
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={accHidden}
              onChange={(e) => setAccHidden(e.target.checked)}
            />
            <span>Hide account from net worth &amp; dashboard totals</span>
          </label>
        </form>
      </Modal>

      {/* DELETE ACCOUNT CONFIRMATION MODAL */}
      <Modal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="Delete Account"
        subtitle="This permanently removes the account and its linked transactions/holdings in this workspace."
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setDeleteTarget(null)}
              disabled={deletingAccount}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleConfirmDeleteAccount()}
              disabled={deletingAccount}
            >
              {deletingAccount ? 'Deleting…' : 'Delete Account'}
            </button>
          </>
        }
      >
        <p className="text-secondary" style={{ fontSize: '0.9rem' }}>
          Are you sure you want to delete <strong>{deleteTarget?.name}</strong> (
          {deleteTarget?.institution})?
        </p>
      </Modal>

      {/* EDIT REGISTERED ROOM MODAL */}
      <Modal
        open={roomModalOpen}
        onClose={() => setRoomModalOpen(false)}
        title={`Edit ${roomType.toUpperCase()} Contribution Room`}
        subtitle="Update CRA annual limit, carry-forward room, and YTD activity"
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setRoomModalOpen(false)}
              disabled={savingRoom}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="registered-room-form"
              className="btn btn-primary"
              disabled={savingRoom}
            >
              {savingRoom ? 'Saving…' : 'Save Room'}
            </button>
          </>
        }
      >
        <form id="registered-room-form" onSubmit={handleSaveRoom} className="stack-md">
          <div className="grid-2">
            <div className="field">
              <label htmlFor="room-type" className="field-label">
                Registered Account
              </label>
              <select
                id="room-type"
                className="select"
                value={roomType}
                onChange={(e) => {
                  const nextType = e.target.value as RegisteredAccountType;
                  setRoomType(nextType);
                  const yrNum = Math.round(Number(roomTaxYear));
                  const found = registeredRooms.find(
                    (r) => r.taxYear === yrNum && r.accountType === nextType,
                  );
                  if (found) {
                    setRoomAnnualLimit(String(found.annualLimit));
                    setRoomCarryForward(String(found.carryForwardRoom));
                    setRoomYtdContributions(String(found.ytdContributions));
                    setRoomYtdWithdrawals(String(found.ytdWithdrawals));
                    setRoomYtdMode(found.ytdMode === 'manual' ? 'manual' : 'auto');
                    setRoomFallbackAutoYtd(found.autoYtdContributions ?? 0);
                    setRoomNotes(found.notes ?? '');
                  } else {
                    const defAnnual = nextType === 'tfsa' ? 7000 : nextType === 'fhsa' ? 8000 : 0;
                    setRoomAnnualLimit(String(defAnnual));
                    setRoomCarryForward('0');
                    setRoomYtdContributions('0');
                    setRoomYtdWithdrawals('0');
                    setRoomYtdMode('auto');
                    setRoomFallbackAutoYtd(0);
                    setRoomNotes('');
                  }
                }}
              >
                <option value="tfsa">TFSA</option>
                <option value="rrsp">RRSP</option>
                <option value="fhsa">FHSA</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="room-year" className="field-label">
                Tax Year
              </label>
              <input
                id="room-year"
                type="number"
                className="input tabular-nums"
                value={roomTaxYear}
                onChange={(e) => {
                  const nextYearStr = e.target.value;
                  setRoomTaxYear(nextYearStr);
                  const yrNum = Math.round(Number(nextYearStr));
                  if (Number.isInteger(yrNum) && yrNum >= 2009 && yrNum <= 2100) {
                    const found = registeredRooms.find(
                      (r) => r.taxYear === yrNum && r.accountType === roomType,
                    );
                    if (found) {
                      setRoomAnnualLimit(String(found.annualLimit));
                      setRoomCarryForward(String(found.carryForwardRoom));
                      setRoomYtdContributions(String(found.ytdContributions));
                      setRoomYtdWithdrawals(String(found.ytdWithdrawals));
                      setRoomYtdMode(found.ytdMode === 'manual' ? 'manual' : 'auto');
                      setRoomFallbackAutoYtd(found.autoYtdContributions ?? 0);
                      setRoomNotes(found.notes ?? '');
                    }
                  }
                }}
                required
              />
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="room-annual" className="field-label">
                Annual Limit (CAD)
              </label>
              <input
                id="room-annual"
                type="number"
                step="0.01"
                min="0"
                className="input tabular-nums"
                value={roomAnnualLimit}
                onChange={(e) => setRoomAnnualLimit(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="room-carry" className="field-label">
                Carry-Forward Room (CAD)
              </label>
              <input
                id="room-carry"
                type="number"
                step="0.01"
                min="0"
                className="input tabular-nums"
                value={roomCarryForward}
                onChange={(e) => setRoomCarryForward(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="field">
            <span className="field-label">YTD Contributions Source</span>
            <div className="row-between row-wrap" style={{ gap: '8px' }}>
              <SegmentedControl<RegisteredYtdMode>
                size="sm"
                ariaLabel="YTD contribution source mode"
                options={YTD_MODE_OPTIONS}
                value={roomYtdMode}
                onChange={(nextMode) => {
                  setRoomYtdMode(nextMode);
                  if (nextMode === 'auto') {
                    setRoomYtdContributions(String(modalAutoYtd));
                  }
                }}
              />
              <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                Auto-summed from activities:{' '}
                <strong className="tabular-nums">
                  {formatCurrency(modalAutoYtd, 'CAD')}
                </strong>
              </span>
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="room-contrib" className="field-label">
                {roomYtdMode === 'auto' && modalAutoYtd > 0
                  ? 'YTD Contributions (Auto-computed CAD)'
                  : 'YTD Contributions (CAD)'}
              </label>
              <input
                id="room-contrib"
                type="number"
                step="0.01"
                min="0"
                className="input tabular-nums"
                value={
                  roomYtdMode === 'auto' && modalAutoYtd > 0
                    ? String(modalAutoYtd)
                    : roomYtdContributions
                }
                disabled={roomYtdMode === 'auto' && modalAutoYtd > 0}
                onChange={(e) => setRoomYtdContributions(e.target.value)}
                required
              />
              {roomYtdMode === 'auto' && modalAutoYtd > 0 ? (
                <span className="field-hint">
                  Switch to Manual override above to enter a custom YTD total.
                </span>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor="room-withdraw" className="field-label">
                YTD Withdrawals (CAD)
              </label>
              <input
                id="room-withdraw"
                type="number"
                step="0.01"
                min="0"
                className="input tabular-nums"
                value={roomYtdWithdrawals}
                onChange={(e) => setRoomYtdWithdrawals(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="room-notes" className="field-label">
              Notes (Optional)
            </label>
            <input
              id="room-notes"
              className="input"
              value={roomNotes}
              onChange={(e) => setRoomNotes(e.target.value)}
              placeholder="From CRA My Account / Notice of Assessment"
            />
          </div>

          <div className="subtle-panel row-between">
            <span className="text-secondary" style={{ fontSize: '0.84rem' }}>
              Total Available: <MoneyText amount={roomPreview.total} currency="CAD" />
            </span>
            <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>
              Remaining Room:{' '}
              <MoneyText
                amount={roomPreview.remaining}
                currency="CAD"
                colorize={roomPreview.remaining < 0}
              />
            </span>
          </div>
        </form>
      </Modal>

      {/* DISCONNECT INSTITUTION CONFIRMATION MODAL */}
      <Modal
        open={disconnectTarget !== null}
        onClose={() => setDisconnectTarget(null)}
        title="Disconnect Institution"
        subtitle="Your existing accounts and historical transactions stay intact locally."
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setDisconnectTarget(null)}
              disabled={disconnecting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleConfirmDisconnect()}
              disabled={disconnecting}
            >
              {disconnecting ? 'Disconnecting…' : 'Disconnect'}
            </button>
          </>
        }
      >
        <p className="text-secondary" style={{ fontSize: '0.9rem' }}>
          Disconnect <strong>{disconnectTarget?.institutionName}</strong> (
          {disconnectTarget?.provider === 'plaid' ? 'Plaid' : 'SnapTrade'})? Linked accounts will
          switch to manual mode so no balances or transactions are lost.
        </p>
      </Modal>
    </div>
  );
}

export default AccountsPage;
