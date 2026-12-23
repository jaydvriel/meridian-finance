import type {
  AcceptReviewRequest,
  AcceptReviewResponse,
  AdvisorQuestionRequest,
  AdvisorQuestionResponse,
  DuplicatesResponse,
  ReviewQueueResponse,
  RulePreviewResponse,
  SavedTransactionView,
  SavedViewsResponse,
  AccountResponse,
  AccountsListResponse,
  AlertsResponse,
  ApplyRulesResponse,
  AuditLogsResponse,
  AuthActionResponse,
  AutoDetectRecurringResponse,
  AutoSyncRunResponse,
  AutoSyncStatusResponse,
  BackupImportRequest,
  BackupImportResponse,
  BudgetOverviewResponse,
  BudgetSplitResponse,
  BulkAuditRequest,
  BulkAuditResponse,
  BulkCategorizeRequest,
  BulkCategorizeResponse,
  CanadianTaxSummaryResponse,
  CopyMonthLimitsRequest,
  CopyMonthLimitsResponse,
  ConnectionSyncResponse,
  SetCategoryMonthLimitRequest,
  ConnectionsListResponse,
  ContributionRoomResponse,
  CreateAccountRequest,
  CreateBudgetCategoryRequest,
  CreateHoldingRequest,
  CreatePlanningScenarioRequest,
  CreateRecurringItemRequest,
  CreateRuleRequest,
  CreateSavingsGoalRequest,
  CreateTransactionRequest,
  CredentialsStatusResponse,
  DashboardResponse,
  DemoResetResponse,
  DisablePinRequest,
  DriveBackupRunResponse,
  DriveBackupStatusResponse,
  HoldingResponse,
  HouseholdGroupInfo,
  HouseholdSummaryResponse,
  ImportConfirmRequest,
  ImportConfirmResponse,
  ImportPreviewRequest,
  ImportPreviewResponse,
  InvestmentsOverviewResponse,
  InvestmentsScope,
  LoginUserRequest,
  LogoutResponse,
  MarkRecurringPaidResponse,
  MoveBudgetMoneyRequest,
  MoveBudgetMoneyResponse,
  PasskeyListResponse,
  PasskeyOptionsResponse,
  PasskeyRegisterVerifyResponse,
  PatchPreferencesRequest,
  PinActionResponse,
  PlaidExchangeRequest,
  PlaidLinkTokenRequest,
  PlaidLinkTokenResponse,
  PlannerDefaultsResponse,
  PlannerScope,
  PlanningScenarioResponse,
  PostRetirementConfigResponse,
  PostRetirementScenarioResponse,
  PostRetirementScenariosResponse,
  RebalanceCalculateRequest,
  RecoverUsernameRequest,
  RecoverUsernameResponse,
  RebalanceCalculateResponse,
  RefreshQuotesResponse,
  RegisterUserRequest,
  RegisteredRoomsResponse,
  RuleResponse,
  RulesListResponse,
  SaveCredentialsRequest,
  SetPinRequest,
  SnapTradePortalUrlRequest,
  SnapTradePortalUrlResponse,
  SplitTransactionRequest,
  SplitTransactionResponse,
  SwitchWorkspaceRequest,
  SystemStatusResponse,
  TransactionResponse,
  TransactionsListResponse,
  TransactionsQuery,
  UnlockPinRequest,
  UpdateAccountRequest,
  UpdateAutoSyncConfigRequest,
  UpdateBudgetCategoryRequest,
  UpdateContributionRoomRequest,
  UpdateHoldingRequest,
  UpdatePlanningScenarioRequest,
  UpdateRecurringItemRequest,
  UpdateRuleRequest,
  UpdateSavingsGoalRequest,
  UpdateTargetWeightsRequest,
  UpdateTransactionRequest,
  UpdateUserProfileRequest,
  UpsertRegisteredRoomRequest,
  UpsertSalaryProfileRequest,
  UsersListResponse,
} from '@shared/types/api';
import type {
  BackupPayload,
  BudgetCategory,
  BudgetSplitConfig,
  PostRetirementConfig,
  RecurringItem,
  SalaryProfile,
  SavingsGoal,
  TimeRange,
  Workspace,
} from '@shared/types/finance';

export type StockRegion = 'all' | 'ca' | 'us' | 'intl';

export interface StockSearchResult {
  symbol: string;
  name: string;
  quoteType: 'EQUITY' | 'ETF' | 'INDEX';
  exchange: string;
  exchangeDisplay: string;
  region: Exclude<StockRegion, 'all'>;
  sector?: string;
  industry?: string;
}

export type StockChartRange = '15M' | '1H' | TimeRange;

export interface StockChartPoint {
  timestamp: number;
  date: string;
  close: number;
  volume?: number | null;
}

export interface StockQuoteResponse {
  symbol: string;
  name: string;
  currency: string;
  exchangeName: string;
  instrumentType: string;
  range: TimeRange;
  isIntraday: boolean;
  price: number;
  previousClose: number;
  change: number;
  changePct: number;
  dayHigh: number | null;
  dayLow: number | null;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
  volume: number | null;
  points: StockChartPoint[];
  fetchedAt: string;
  /** True when served from the persisted last-known cache because Yahoo failed. */
  stale?: boolean;
  /** ISO timestamp the stale snapshot was originally fetched. */
  asOf?: string;
}

export interface StockBatchQuote {
  symbol: string;
  name: string;
  currency: string;
  price: number;
  previousClose: number;
  change: number;
  changePct: number;
  fiftyTwoWeekHigh?: number | null;
  fiftyTwoWeekLow?: number | null;
  stale?: boolean;
  asOf?: string;
}

export interface StockDetailsResponse {
  symbol: string;
  marketCap: number | null;
  trailingPE: number | null;
  forwardPE: number | null;
  eps: number | null;
  dividendYield: number | null;
  dividendRate: number | null;
  exDividendDate: string | null;
  beta: number | null;
  fiftyDayAverage: number | null;
  twoHundredDayAverage: number | null;
  averageVolume: number | null;
  sector: string | null;
  industry: string | null;
  earningsDate: string | null;
  payoutRatio: number | null;
  priceToBook: number | null;
  beta5Y: number | null;
  fetchedAt: string;
  stale?: boolean;
  asOf?: string;
}

export type StockAlertKind = 'above' | 'below' | 'move_pct' | 'near_52w_high' | 'near_52w_low';

export interface StockAlertDto {
  id: string;
  symbol: string;
  kind: StockAlertKind;
  threshold: number;
  triggeredAt: string | null;
  triggeredDetail: string | null;
  createdAt: string;
}

export interface StockPlanDto {
  symbol: string;
  targetBuy: number | null;
  targetSell: number | null;
  thesis: string;
  tags: string[];
  updatedAt: string | null;
}

export interface StockComparePoint {
  timestamp: number;
  date: string;
  stockPct: number;
  benchPct: number | null;
}

export interface StockCompareResponse {
  symbol: string;
  benchmark: string;
  range: string;
  points: StockComparePoint[];
}

export interface StockNewsItem {
  title: string;
  publisher: string;
  link: string;
  publishedAt: string | null;
}

export interface StockWatchlistResponse {
  symbols: string[] | null;
  configured: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type PinLockedHandler = () => void;

const pinLockedListeners = new Set<PinLockedHandler>();

export function onPinLocked(handler: PinLockedHandler): () => void {
  pinLockedListeners.add(handler);
  return () => {
    pinLockedListeners.delete(handler);
  };
}

function notifyPinLocked(): void {
  for (const listener of pinLockedListeners) {
    listener();
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('meridian:pin-locked'));
  }
}

function buildQuery(
  params?: Record<string, string | number | boolean | string[] | undefined | null>,
): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      const items = value.map((item) => item.trim()).filter(Boolean);
      if (items.length > 0) {
        sp.set(key, items.join(','));
      }
      continue;
    }
    sp.set(key, String(value));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

function buildTransactionsQuery(query?: TransactionsQuery): string {
  if (!query) return '';
  return buildQuery({
    search: query.search,
    accountId: query.accountId,
    category: query.category,
    categories: query.categories,
    bucket: query.bucket,
    auditTag: query.auditTag,
    reviewState: query.reviewState,
    txId: query.txId,
    direction: query.direction,
    pendingOnly: query.pendingOnly,
    recurringOnly: query.recurringOnly,
    importBatchId: query.importBatchId,
    includeTransfers: query.includeTransfers,
    from: query.from,
    to: query.to,
    limit: query.limit,
    offset: query.offset,
  });
}

const DEFAULT_TIMEOUT_MS = 12_000;
const LONG_TIMEOUT_MS = 60_000;

async function request<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const canUseAbort = !init.signal && typeof AbortController !== 'undefined' && timeoutMs > 0;
  const controller = canUseAbort ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers,
      credentials: 'include',
      signal: init.signal ?? controller?.signal,
    });
  } catch (err) {
    if (controller?.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new ApiError(
        408,
        'TIMEOUT',
        'Server took too long to respond. Check your connection and try again.',
      );
    }
    throw err;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }

  const text = await response.text();
  let parsed: unknown = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    const code =
      obj && typeof obj.code === 'string'
        ? obj.code
        : obj && typeof obj.error === 'string'
          ? obj.error
          : 'API_ERROR';
    const message =
      obj && typeof obj.message === 'string'
        ? obj.message
        : obj && typeof obj.error === 'string'
          ? obj.error
          : response.statusText || `HTTP ${response.status}`;

    if (response.status === 401 && code === 'PIN_LOCKED') {
      notifyPinLocked();
    }

    throw new ApiError(response.status, code, message, parsed);
  }

  return (parsed === undefined ? {} : parsed) as T;
}

export const api = {
  system: {
    status: () => request<SystemStatusResponse>('/api/system/status'),
    alerts: () => request<AlertsResponse>('/api/system/alerts'),
    household: (month?: string) =>
      request<HouseholdSummaryResponse>(`/api/system/household${buildQuery({ month })}`),
    setHouseholdOptIn: (optedIn: boolean) =>
      request<{ householdOptIn: boolean; householdId?: string | null }>('/api/system/household/opt-in', {
        method: 'PATCH',
        body: JSON.stringify({ optedIn }),
      }),
    listHouseholds: () =>
      request<{ households: HouseholdGroupInfo[] }>('/api/system/households'),
    createHousehold: (name: string, assignCurrentUser = true) =>
      request<{ household: HouseholdGroupInfo }>('/api/system/households', {
        method: 'POST',
        body: JSON.stringify({ name, assignCurrentUser }),
      }),
    joinHousehold: (inviteCode: string) =>
      request<{ household: HouseholdGroupInfo }>('/api/system/households/join', {
        method: 'POST',
        body: JSON.stringify({ inviteCode }),
      }),
    leaveHousehold: () =>
      request<{ householdOptIn: false; householdId: null }>('/api/system/households/leave', {
        method: 'POST',
      }),
    renameHousehold: (name: string) =>
      request<{ householdId: string; name: string }>('/api/system/households/current', {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      }),
    assignHousehold: (userId: string, householdId: string | null) =>
      request<{ userId: string; householdId: string | null }>('/api/system/households/assign', {
        method: 'POST',
        body: JSON.stringify({ userId, householdId }),
      }),
    switchWorkspace: (req: SwitchWorkspaceRequest) =>
      request<SystemStatusResponse>('/api/system/workspace', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    patchPreferences: (req: PatchPreferencesRequest) =>
      request<SystemStatusResponse>('/api/system/preferences', {
        method: 'PATCH',
        body: JSON.stringify(req),
      }),
    updatePreferences: (patch: PatchPreferencesRequest) =>
      request<SystemStatusResponse>('/api/system/preferences', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    setPin: (req: SetPinRequest) =>
      request<PinActionResponse>('/api/system/pin/set', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    unlockPin: (req: UnlockPinRequest) =>
      request<PinActionResponse>('/api/system/pin/unlock', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    disablePin: (req: DisablePinRequest) =>
      request<PinActionResponse>('/api/system/pin/disable', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    enterDemo: () =>
      request<LogoutResponse>('/api/system/auth/demo', {
        method: 'POST',
      }),
    logout: () =>
      request<LogoutResponse>('/api/system/auth/logout', {
        method: 'POST',
      }),
    registerUser: (req: RegisterUserRequest) =>
      request<AuthActionResponse>('/api/system/auth/register', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    loginUser: (req: LoginUserRequest) =>
      request<AuthActionResponse>('/api/system/auth/login', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    recoverUsername: (req: RecoverUsernameRequest) =>
      request<RecoverUsernameResponse>('/api/system/auth/recover-username', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    listPasskeys: () => request<PasskeyListResponse>('/api/system/auth/passkeys'),
    passkeyRegisterOptions: () =>
      request<PasskeyOptionsResponse>('/api/system/auth/passkey/register/options', {
        method: 'POST',
      }),
    passkeyRegisterVerify: (req: {
      challengeToken: string;
      response: unknown;
      label?: string;
    }) =>
      request<PasskeyRegisterVerifyResponse>('/api/system/auth/passkey/register/verify', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    deletePasskey: (id: string) =>
      request<{ ok: boolean }>(`/api/system/auth/passkeys/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    passkeyLoginOptions: (username?: string) =>
      request<PasskeyOptionsResponse>('/api/system/auth/passkey/login/options', {
        method: 'POST',
        body: JSON.stringify({ username }),
      }),
    passkeyLoginVerify: (req: { challengeToken: string; response: unknown }) =>
      request<AuthActionResponse>('/api/system/auth/passkey/login/verify', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    listUsers: () => request<UsersListResponse>('/api/system/users'),
    adminResetPassword: (userId: string, newPassword: string) =>
      request<{ ok: boolean }>(`/api/system/users/${encodeURIComponent(userId)}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      }),
    listAuditLogs: (limit = 50) =>
      request<AuditLogsResponse>(`/api/system/audit-logs${buildQuery({ limit })}`),
    updateMyProfile: (req: UpdateUserProfileRequest) =>
      request<AuthActionResponse>('/api/system/users/me', {
        method: 'PATCH',
        body: JSON.stringify(req),
      }),
    askAdvisor: (req: AdvisorQuestionRequest) =>
      request<AdvisorQuestionResponse>('/api/system/advisor', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    getAdvisorSettings: () =>
      request<{
        enabled: boolean;
        configured: boolean;
        model: string;
        hasSavedKey?: boolean;
        source?: 'env' | 'saved' | 'none';
      }>('/api/system/advisor/settings'),
    setAdvisorSettings: (
      input: boolean | { enabled?: boolean; apiKey?: string | null },
    ) =>
      request<{
        enabled: boolean;
        configured: boolean;
        model: string;
        hasSavedKey?: boolean;
        source?: 'env' | 'saved' | 'none';
      }>('/api/system/advisor/settings', {
        method: 'PATCH',
        body: JSON.stringify(typeof input === 'boolean' ? { enabled: input } : input),
      }),
    deleteUser: (id: string) =>
      request<{ ok: boolean; status: SystemStatusResponse }>(
        `/api/system/users/${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
        },
      ),
    resetDemo: () =>
      request<DemoResetResponse>('/api/system/demo/reset', {
        method: 'POST',
      }),
    exportBackup: (workspace?: Workspace) =>
      request<BackupPayload>(`/api/system/backup/export${buildQuery({ workspace })}`),
    importBackup: (req: BackupImportRequest) =>
      request<BackupImportResponse>('/api/system/backup/import', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    sqliteBackupUrl: () => '/api/system/backup/sqlite',
    driveBackupStatus: () =>
      request<DriveBackupStatusResponse>('/api/system/backup/drive-status'),
    runDriveBackup: () =>
      request<DriveBackupRunResponse>('/api/system/backup/drive-now', {
        method: 'POST',
      }),
  },

  dashboard: {
    get: (workspace?: Workspace) =>
      request<DashboardResponse>(`/api/dashboard${buildQuery({ workspace })}`),
  },

  accounts: {
    list: (workspace?: Workspace) =>
      request<AccountsListResponse>(`/api/accounts${buildQuery({ workspace })}`),
    create: (req: CreateAccountRequest) =>
      request<AccountResponse>('/api/accounts', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    update: (id: string, req: UpdateAccountRequest) =>
      request<AccountResponse>(`/api/accounts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(req),
      }),
    remove: (id: string) =>
      request<{ ok?: boolean }>(`/api/accounts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    listRegisteredRooms: (taxYear?: number) =>
      request<RegisteredRoomsResponse>(
        `/api/accounts/registered-rooms${buildQuery({ taxYear })}`,
      ),
    upsertRegisteredRoom: (req: UpsertRegisteredRoomRequest) =>
      request<RegisteredRoomsResponse>('/api/accounts/registered-rooms', {
        method: 'PUT',
        body: JSON.stringify(req),
      }),
  },

  transactions: {
    list: (query?: TransactionsQuery) =>
      request<TransactionsListResponse>(`/api/transactions${buildTransactionsQuery(query)}`),
    exportCsvUrl: (query?: TransactionsQuery) =>
      `/api/transactions/export${buildTransactionsQuery(query)}`,
    getById: (id: string) =>
      request<TransactionResponse>(`/api/transactions/${encodeURIComponent(id)}`),
    create: (req: CreateTransactionRequest) =>
      request<TransactionResponse>('/api/transactions', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    update: (id: string, req: UpdateTransactionRequest) =>
      request<TransactionResponse>(`/api/transactions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(req),
      }),
    remove: (id: string) =>
      request<{ ok?: boolean }>(`/api/transactions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    bulkCategorize: (req: BulkCategorizeRequest) =>
      request<BulkCategorizeResponse>('/api/transactions/bulk-categorize', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    bulkAudit: (req: BulkAuditRequest) =>
      request<BulkAuditResponse>('/api/transactions/bulk-audit', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    split: (id: string, req: SplitTransactionRequest) =>
      request<SplitTransactionResponse>(
        `/api/transactions/${encodeURIComponent(id)}/split`,
        {
          method: 'POST',
          body: JSON.stringify(req),
        },
      ),
    listRules: () => request<RulesListResponse>('/api/transactions/rules'),
    createRule: (req: CreateRuleRequest) =>
      request<RuleResponse>('/api/transactions/rules', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    deleteRule: (id: string) =>
      request<{ ok?: boolean }>(`/api/transactions/rules/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    applyRules: () =>
      request<ApplyRulesResponse>('/api/transactions/rules/apply', {
        method: 'POST',
      }),
    reviewQueue: (limit?: number) =>
      request<ReviewQueueResponse>(`/api/transactions/review${buildQuery({ limit })}`),
    acceptReview: (req: AcceptReviewRequest) =>
      request<AcceptReviewResponse>('/api/transactions/review/accept', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    rulePreview: (merchant: string, category: string) =>
      request<RulePreviewResponse>(
        `/api/transactions/rules/preview${buildQuery({ merchant, category })}`,
      ),
    duplicates: () => request<DuplicatesResponse>('/api/transactions/duplicates'),
    dismissDuplicate: (id: string) =>
      request<{ ok?: boolean }>(
        `/api/transactions/${encodeURIComponent(id)}/dismiss-duplicate`,
        { method: 'POST' },
      ),
    getViews: () => request<SavedViewsResponse>('/api/transactions/views'),
    saveViews: (views: SavedTransactionView[]) =>
      request<SavedViewsResponse>('/api/transactions/views', {
        method: 'PUT',
        body: JSON.stringify({ views }),
      }),
  },

  budget: {
    overview: (month?: string, excludeAudit?: string) =>
      request<BudgetOverviewResponse>(
        `/api/budget${buildQuery({ month, excludeAudit: excludeAudit || undefined })}`,
      ),
    upsertSalary: (req: UpsertSalaryProfileRequest) =>
      request<{ salaryProfile: SalaryProfile }>('/api/budget/salary', {
        method: 'PUT',
        body: JSON.stringify(req),
      }),
    createCategory: (req: CreateBudgetCategoryRequest) =>
      request<{ category: BudgetCategory }>('/api/budget/categories', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    updateCategory: (id: string, req: UpdateBudgetCategoryRequest) =>
      request<{ category: BudgetCategory }>(
        `/api/budget/categories/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(req),
        },
      ),
    deleteCategory: (id: string) =>
      request<{ ok?: boolean }>(`/api/budget/categories/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    setCategoryMonthLimit: (id: string, req: SetCategoryMonthLimitRequest) =>
      request<{ ok: boolean; categoryId: string; month: string; monthlyLimit: number }>(
        `/api/budget/categories/${encodeURIComponent(id)}/limit`,
        {
          method: 'PUT',
          body: JSON.stringify(req),
        },
      ),
    copyMonthLimits: (req: CopyMonthLimitsRequest) =>
      request<CopyMonthLimitsResponse>('/api/budget/limits/copy-month', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    createRecurring: (req: CreateRecurringItemRequest) =>
      request<{ item: RecurringItem }>('/api/budget/recurring', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    updateRecurring: (id: string, req: UpdateRecurringItemRequest) =>
      request<{ item: RecurringItem }>(
        `/api/budget/recurring/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(req),
        },
      ),
    deleteRecurring: (id: string) =>
      request<{ ok?: boolean }>(`/api/budget/recurring/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    autoDetectRecurring: () =>
      request<AutoDetectRecurringResponse>('/api/budget/recurring/auto-detect', {
        method: 'POST',
      }),
    createGoal: (req: CreateSavingsGoalRequest) =>
      request<{ goal: SavingsGoal }>('/api/budget/goals', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    updateGoal: (id: string, req: UpdateSavingsGoalRequest) =>
      request<{ goal: SavingsGoal }>(`/api/budget/goals/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(req),
      }),
    deleteGoal: (id: string) =>
      request<{ ok?: boolean }>(`/api/budget/goals/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    syncGoalBalance: (id: string) =>
      request<{ goal: SavingsGoal }>(
        `/api/budget/goals/${encodeURIComponent(id)}/sync-balance`,
        {
          method: 'POST',
        },
      ),
    getSplit: () => request<BudgetSplitResponse>('/api/budget/split'),
    updateSplit: (split: BudgetSplitConfig) =>
      request<BudgetSplitResponse>('/api/budget/split', {
        method: 'PUT',
        body: JSON.stringify(split),
      }),
    moveMoney: (req: MoveBudgetMoneyRequest) =>
      request<MoveBudgetMoneyResponse>('/api/budget/move-money', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    markRecurringPaid: (id: string) =>
      request<MarkRecurringPaidResponse>(
        `/api/budget/recurring/${encodeURIComponent(id)}/mark-paid`,
        {
          method: 'POST',
        },
      ),
    listRules: () => request<RulesListResponse>('/api/budget/rules'),
    createRule: (req: CreateRuleRequest) =>
      request<RuleResponse>('/api/budget/rules', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    updateRule: (id: string, req: UpdateRuleRequest) =>
      request<RuleResponse>(`/api/budget/rules/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(req),
      }),
    deleteRule: (id: string) =>
      request<{ ok?: boolean }>(`/api/budget/rules/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    applyExistingRules: () =>
      request<ApplyRulesResponse>('/api/budget/rules/apply-existing', {
        method: 'POST',
      }),
  },

  investments: {
    taxSummary: (year?: number) =>
      request<CanadianTaxSummaryResponse>(`/api/investments/tax-summary${buildQuery({ year })}`),
    overview: (
      range: TimeRange = '1Y',
      options?: { from?: string; to?: string; scope?: InvestmentsScope },
    ) =>
      request<InvestmentsOverviewResponse>(
        `/api/investments${buildQuery({
          range,
          from: options?.from || undefined,
          to: options?.to || undefined,
          scope: options?.scope && options.scope !== 'personal' ? options.scope : undefined,
        })}`,
      ),
    createHolding: (req: CreateHoldingRequest) =>
      request<HoldingResponse>('/api/investments/holdings', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    updateHolding: (id: string, req: UpdateHoldingRequest) =>
      request<HoldingResponse>(`/api/investments/holdings/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(req),
      }),
    deleteHolding: (id: string) =>
      request<{ ok?: boolean }>(`/api/investments/holdings/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    refreshQuotes: () =>
      request<RefreshQuotesResponse>('/api/investments/refresh-quotes', {
        method: 'POST',
      }),
    calculateRebalance: (req: RebalanceCalculateRequest) =>
      request<RebalanceCalculateResponse>('/api/investments/rebalance/calculate', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    updateTargetWeights: (req: UpdateTargetWeightsRequest) =>
      request<{ ok?: boolean; updated?: number }>('/api/investments/target-weights', {
        method: 'PUT',
        body: JSON.stringify(req),
      }),
    getContributionRoom: (taxYear?: number) =>
      request<ContributionRoomResponse>(
        `/api/investments/contribution-room${buildQuery({ taxYear })}`,
      ),
    saveContributionRoom: (req: UpdateContributionRoomRequest) =>
      request<ContributionRoomResponse>('/api/investments/contribution-room', {
        method: 'PUT',
        body: JSON.stringify(req),
      }),
  },

  stocks: {
    search: (q: string, region: StockRegion = 'all') =>
      request<{ results: StockSearchResult[] }>(
        `/api/stocks/search${buildQuery({ q, region })}`,
      ),
    quote: (symbol: string, range: StockChartRange = '1Y', customRange?: { from?: string; to?: string }) =>
      request<StockQuoteResponse>(
        `/api/stocks/quote/${encodeURIComponent(symbol)}${buildQuery({
          range,
          from: customRange?.from || undefined,
          to: customRange?.to || undefined,
        })}`,
      ),
    batch: (symbols: string[]) =>
      request<{ quotes: StockBatchQuote[] }>(
        `/api/stocks/batch${buildQuery({ symbols: symbols.join(',') })}`,
      ),
    details: (symbol: string) =>
      request<StockDetailsResponse>(`/api/stocks/details/${encodeURIComponent(symbol)}`),
    news: (symbol: string) =>
      request<{ items: StockNewsItem[] }>(`/api/stocks/news/${encodeURIComponent(symbol)}`),
    alerts: (symbol?: string) =>
      request<{ alerts: StockAlertDto[] }>(`/api/stocks/alerts${buildQuery({ symbol })}`),
    createAlert: (req: { symbol: string; kind: StockAlertKind; threshold: number }) =>
      request<StockAlertDto>('/api/stocks/alerts', { method: 'POST', body: JSON.stringify(req) }),
    rearmAlert: (id: string) =>
      request<{ ok: boolean }>(`/api/stocks/alerts/${encodeURIComponent(id)}/rearm`, {
        method: 'POST',
      }),
    deleteAlert: (id: string) =>
      request<{ ok: boolean }>(`/api/stocks/alerts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    plan: (symbol: string) =>
      request<StockPlanDto>(`/api/stocks/plan/${encodeURIComponent(symbol)}`),
    plans: () => request<{ plans: StockPlanDto[] }>('/api/stocks/plans'),
    savePlan: (
      symbol: string,
      req: { targetBuy?: number | null; targetSell?: number | null; thesis?: string; tags?: string[] },
    ) =>
      request<StockPlanDto>(`/api/stocks/plan/${encodeURIComponent(symbol)}`, {
        method: 'PUT',
        body: JSON.stringify(req),
      }),
    compare: (symbol: string, benchmark: string, range: StockChartRange) =>
      request<StockCompareResponse>(
        `/api/stocks/compare${buildQuery({ symbol, benchmark, range })}`,
      ),
    getWatchlist: () => request<StockWatchlistResponse>('/api/stocks/watchlist'),
    saveWatchlist: (symbols: string[]) =>
      request<StockWatchlistResponse>('/api/stocks/watchlist', {
        method: 'PUT',
        body: JSON.stringify({ symbols }),
      }),
  },

  planner: {
    defaults: (scope?: PlannerScope) =>
      request<PlannerDefaultsResponse>(
        `/api/planner${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
      ),
    createScenario: (req: CreatePlanningScenarioRequest, scope?: PlannerScope) =>
      request<PlanningScenarioResponse>(
        `/api/planner/scenarios${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
        {
          method: 'POST',
          body: JSON.stringify(req),
        },
      ),
    updateScenario: (id: string, req: UpdatePlanningScenarioRequest, scope?: PlannerScope) =>
      request<PlanningScenarioResponse>(
        `/api/planner/scenarios/${encodeURIComponent(id)}${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
        {
          method: 'PATCH',
          body: JSON.stringify(req),
        },
      ),
    deleteScenario: (id: string, scope?: PlannerScope) =>
      request<{ ok?: boolean }>(
        `/api/planner/scenarios/${encodeURIComponent(id)}${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
        {
          method: 'DELETE',
        },
      ),
    getPostRetirement: (scope?: PlannerScope) =>
      request<PostRetirementConfigResponse>(
        `/api/planner/post-retirement${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
      ),
    savePostRetirement: (config: PostRetirementConfig, scope?: PlannerScope) =>
      request<PostRetirementConfigResponse>(
        `/api/planner/post-retirement${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
        {
          method: 'PUT',
          body: JSON.stringify(config),
        },
      ),
    listPostRetirementScenarios: (scope?: PlannerScope) =>
      request<PostRetirementScenariosResponse>(
        `/api/planner/post-retirement/scenarios${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
      ),
    createPostRetirementScenario: (
      req: { name: string; config: PostRetirementConfig },
      scope?: PlannerScope,
    ) =>
      request<PostRetirementScenarioResponse>(
        `/api/planner/post-retirement/scenarios${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
        {
          method: 'POST',
          body: JSON.stringify(req),
        },
      ),
    updatePostRetirementScenario: (
      id: string,
      req: { name?: string; config?: PostRetirementConfig },
      scope?: PlannerScope,
    ) =>
      request<PostRetirementScenarioResponse>(
        `/api/planner/post-retirement/scenarios/${encodeURIComponent(id)}${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
        {
          method: 'PATCH',
          body: JSON.stringify(req),
        },
      ),
    deletePostRetirementScenario: (id: string, scope?: PlannerScope) =>
      request<{ ok?: boolean }>(
        `/api/planner/post-retirement/scenarios/${encodeURIComponent(id)}${buildQuery({ scope: scope && scope !== 'personal' ? scope : undefined })}`,
        {
          method: 'DELETE',
        },
      ),
  },

  connections: {
    list: () => request<ConnectionsListResponse>('/api/connections'),
    saveCredentials: (req: SaveCredentialsRequest) =>
      request<CredentialsStatusResponse>('/api/connections/credentials', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    createPlaidLinkToken: (req: PlaidLinkTokenRequest) =>
      request<PlaidLinkTokenResponse>('/api/connections/plaid/link-token', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    exchangePlaidToken: (req: PlaidExchangeRequest) =>
      request<ConnectionSyncResponse>('/api/connections/plaid/exchange', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    syncPlaid: (id: string) =>
      request<ConnectionSyncResponse>(
        `/api/connections/plaid/${encodeURIComponent(id)}/sync`,
        {
          method: 'POST',
        },
        LONG_TIMEOUT_MS,
      ),
    createSnapTradePortalUrl: (req: SnapTradePortalUrlRequest = {}) =>
      request<SnapTradePortalUrlResponse>('/api/connections/snaptrade/portal-url', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    syncSnapTrade: () =>
      request<ConnectionSyncResponse>(
        '/api/connections/snaptrade/sync',
        {
          method: 'POST',
        },
        LONG_TIMEOUT_MS,
      ),
    autoSyncStatus: () => request<AutoSyncStatusResponse>('/api/connections/auto-sync'),
    updateAutoSync: (req: UpdateAutoSyncConfigRequest) =>
      request<AutoSyncStatusResponse>('/api/connections/auto-sync', {
        method: 'PATCH',
        body: JSON.stringify(req),
      }),
    runAutoSyncNow: () =>
      request<AutoSyncRunResponse>(
        '/api/connections/auto-sync/run',
        {
          method: 'POST',
        },
        LONG_TIMEOUT_MS,
      ),
    remove: (id: string) =>
      request<{ ok?: boolean }>(`/api/connections/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    previewImport: (req: ImportPreviewRequest) =>
      request<ImportPreviewResponse>('/api/connections/import/preview', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    confirmImport: (req: ImportConfirmRequest) =>
      request<ImportConfirmResponse>(
        '/api/connections/import/confirm',
        {
          method: 'POST',
          body: JSON.stringify(req),
        },
        LONG_TIMEOUT_MS,
      ),
  },
};
