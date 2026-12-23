import type {
  Account,
  AccountClass,
  AccountSubtype,
  BackupPayload,
  BudgetCategory,
  BudgetSplitConfig,
  CategorizationRule,
  ConnectionItem,
  ConnectionProvider,
  Currency,
  EnrichedHolding,
  Holding,
  HoldingAssetClass,
  HoldingGeography,
  ImportPreviewResult,
  ImportRow,
  ImportSourceType,
  InvestmentActivity,
  MarketQuote,
  PayFrequency,
  PlanningScenario,
  PostRetirementConfig,
  ProvinceCode,
  RecurringCadence,
  RecurringItem,
  RegisteredAccountType,
  RegisteredRoom,
  RegisteredYtdMode,
  SalaryDeduction,
  SalaryProfile,
  SavingsGoal,
  ThemeMode,
  TimeRange,
  Transaction,
  TransactionAuditTag,
  TransactionBucket,
  Workspace,
} from './finance';

export type { BudgetSplitConfig, PostRetirementConfig, ProvinceCode, RegisteredYtdMode };

// ---------------------------------------------------------------------------
// /api/system
// ---------------------------------------------------------------------------

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  recoveryPhone?: string | null;
  recoveryEmail?: string | null;
  dateOfBirth?: string | null;
  isAdmin: boolean;
  hasPasskey?: boolean;
  householdOptIn?: boolean;
  householdId?: string | null;
  householdName?: string | null;
  createdAt?: string;
}

export interface SystemStatusResponse {
  activeWorkspace: Workspace;
  theme: ThemeMode;
  privacyBlur: boolean;
  pinEnabled: boolean;
  pinLocked: boolean;
  authMode: 'local' | 'cloud';
  authBootstrapRequired: boolean;
  passwordManagedByEnv: boolean;
  canDisableLock: boolean;
  multiUserEnabled: boolean;
  currentUser: UserProfile | null;
  profiles: UserProfile[];
  fxRate: number;
  fxSource: string;
  fxOverride: number | null;
  fhsaEligible: boolean;
  province?: ProvinceCode;
  budgetSplit?: BudgetSplitConfig;
  pendingReviewCount?: number;
  trustedUserIds?: string[];
  demoGuest?: boolean;
  advisorAiEnabled?: boolean;
  advisorAiConfigured?: boolean;
}

export type AlertSeverity = 'danger' | 'warning' | 'info';
export type AlertCategory =
  | 'sync'
  | 'budget'
  | 'bill'
  | 'stock'
  | 'review'
  | 'duplicates'
  | 'room'
  | 'backup';
export type AlertEntityType =
  | 'connection'
  | 'budget'
  | 'bill'
  | 'stock'
  | 'review'
  | 'duplicates'
  | 'room'
  | 'backup';

export interface AlertItem {
  id: string;
  severity: AlertSeverity;
  category: AlertCategory;
  entityType?: AlertEntityType;
  entityId?: string;
  triggeredAt?: string | null;
  title: string;
  detail: string;
  href: string;
}

export interface AlertsResponse {
  alerts: AlertItem[];
  count: number;
  generatedAt: string;
}

export interface HouseholdMemberSummary {
  id: string;
  username: string;
  displayName: string;
  netWorthCad: number;
  assetsCad: number;
  liabilitiesCad: number;
  monthlyIncomeCad: number;
  monthlySpentCad: number;
  monthlyBudgetLimitCad: number;
}

export interface HouseholdCategorySummary {
  name: string;
  categoryId?: string | null;
  bucket: TransactionBucket;
  spentCad: number;
  selfSpentCad?: number;
  budgetedCad: number;
  memberCount: number;
}

export interface HouseholdGroupInfo {
  id: string;
  name: string;
  inviteCode: string;
  memberCount?: number;
  createdAt?: string;
}

export interface HouseholdSummaryResponse {
  isOptedIn: boolean;
  household?: HouseholdGroupInfo | null;
  month: string;
  memberCount: number;
  members: HouseholdMemberSummary[];
  combined: {
    netWorthCad: number;
    assetsCad: number;
    liabilitiesCad: number;
    monthlyIncomeCad: number;
    monthlySpentCad: number;
    monthlyBudgetLimitCad: number;
    savingsRatePct: number;
  } | null;
  categoryTotals: HouseholdCategorySummary[];
}

export interface TaxAcbPosition {
  symbol: string;
  shares: number;
  acbTotalCad: number;
  acbPerShareCad: number;
  accountNames: string[];
  accountIds?: string[];
}

export interface TaxRealizedGainEntry {
  id: string;
  date: string;
  symbol: string;
  accountId?: string;
  accountName: string;
  quantity: number;
  proceedsCad: number;
  adjustedCostBaseCad: number;
  feesCad: number;
  gainOrLossCad: number;
  currency: Currency;
}

export interface TaxIncomeEntry {
  symbol: string;
  incomeType: 'dividend' | 'interest';
  totalCad: number;
  totalOriginal: number;
  currency: Currency;
  isForeignUsd: boolean;
  count: number;
  accountIds?: string[];
}

export interface CanadianTaxSummaryResponse {
  taxYear: number;
  availableYears: number[];
  inclusionRate: number;
  fxRate: number;
  nonRegisteredAccountCount: number;
  totalProceedsCad: number;
  totalAdjustedCostBaseCad: number;
  netCapitalGainCad: number;
  taxableCapitalGainCad: number;
  taxableDividendsCad: number;
  taxableInterestCad: number;
  foreignUsdDividendsCad: number;
  registeredIncomeExcludedCad: number;
  realizedGains: TaxRealizedGainEntry[];
  incomeEntries: TaxIncomeEntry[];
  acbPositions: TaxAcbPosition[];
}

export interface AuditLogEntry {
  id: string;
  actorUserId: string | null;
  actorUsername: string;
  action: string;
  targetType: string;
  targetId: string | null;
  detail: string | null;
  createdAt: string;
}

export interface AuditLogsResponse {
  logs: AuditLogEntry[];
}

export interface SwitchWorkspaceRequest {
  workspace: Workspace;
}

export interface PatchPreferencesRequest {
  theme?: ThemeMode;
  privacyBlur?: boolean;
  fxOverride?: number | null;
  fhsaEligible?: boolean;
  province?: ProvinceCode;
}

export interface SetPinRequest {
  pin: string;
  currentPin?: string;
}

export interface UnlockPinRequest {
  pin: string;
}

export interface DisablePinRequest {
  pin: string;
}

export interface PinActionResponse {
  ok: boolean;
  status: SystemStatusResponse;
}

export interface RegisterUserRequest {
  username: string;
  displayName?: string;
  password: string;
  recoveryPhone?: string;
  recoveryEmail?: string;
}

export interface LoginUserRequest {
  username: string;
  password: string;
}

export interface RecoverUsernameRequest {
  identifier: string;
}

export interface RecoverUsernameResponse {
  ok: boolean;
  matches: Array<{
    username: string;
    displayName: string;
  }>;
}

export interface UpdateUserProfileRequest {
  username?: string;
  displayName?: string;
  recoveryPhone?: string | null;
  recoveryEmail?: string | null;
  dateOfBirth?: string | null;
  currentPassword?: string;
  newPassword?: string;
}

export interface AuthActionResponse {
  ok: boolean;
  user: UserProfile;
  status: SystemStatusResponse;
}

export interface UsersListResponse {
  users: UserProfile[];
}

export interface AdvisorRecommendation {
  title: string;
  detail: string;
  priority: 'high' | 'medium' | 'opportunity' | 'positive';
  actionLabel?: string;
  actionTo?: string;
}

export interface AdvisorChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AdvisorQuestionRequest {
  question: string;
  scope?: 'personal' | 'household';
  history?: AdvisorChatMessage[];
}

export interface AdvisorComparisonTable {
  columns: string[];
  rows: Array<{
    metric: string;
    values: string[];
  }>;
}

export interface AdvisorQuestionResponse {
  answer: string;
  recommendations: AdvisorRecommendation[];
  contextSummary: string;
  comparisonTable?: AdvisorComparisonTable;
  engine?: 'gemini' | 'local';
  usedFallback?: boolean;
}

export interface PasskeySummary {
  id: string;
  label: string;
  deviceType: string | null;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeyListResponse {
  passkeys: PasskeySummary[];
}

export interface PasskeyOptionsResponse {
  options: Record<string, unknown>;
  challengeToken: string;
}

export interface PasskeyRegisterVerifyResponse {
  ok: boolean;
  passkey: PasskeySummary;
}

export interface LogoutResponse {
  ok: boolean;
  status: SystemStatusResponse;
}

export interface DemoResetResponse {
  ok: boolean;
  status: SystemStatusResponse;
  counts: {
    accounts: number;
    transactions: number;
    holdings: number;
  };
}

export interface BackupImportRequest {
  payload: BackupPayload;
  targetWorkspace?: Workspace;
  mode?: 'replace' | 'merge';
}

export interface BackupImportResponse {
  ok: boolean;
  workspace: Workspace;
  imported: {
    accounts: number;
    transactions: number;
    holdings: number;
    categories?: number;
    rules?: number;
    recurring?: number;
    goals?: number;
    scenarios?: number;
    rooms?: number;
    activities?: number;
    salary?: number;
    stockPlans?: number;
    stockAlerts?: number;
  };
}

export interface DriveBackupStatusResponse {
  configured: boolean;
  backupDir: string | null;
  driveMounted: boolean;
  lastBackupAt: string | null;
  lastBackupFile: string | null;
  backupCount: number;
  keepCount: number;
}

export interface DriveBackupRunResponse {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  fileName?: string;
  sizeBytes?: number;
  createdAt?: string;
  status: DriveBackupStatusResponse;
}

// ---------------------------------------------------------------------------
// /api/dashboard
// ---------------------------------------------------------------------------

export interface NetWorthHistoryPoint {
  date: string;
  netWorthCad: number;
  assetsCad: number;
  liabilitiesCad: number;
  investmentsCad: number;
}

export interface CashFlowMonthSummary {
  month: string;
  incomeCad: number;
  expensesCad: number;
  netSavingsCad: number;
  savingsRatePct: number;
}

export interface BudgetBucketSummary {
  bucket: 'needs' | 'wants' | 'savings';
  targetPct: number;
  actualPct: number;
  budgetedCad: number;
  spentCad: number;
}

export interface DashboardAccountSummary extends Account {
  holdingsValueCad: number;
  cashBalanceCad: number;
  totalValueCad: number;
}

export interface DashboardRegisteredRoomSummary extends RegisteredRoom {
  totalRoom: number;
  remainingRoom: number;
  utilizationPct: number;
}

export interface DashboardConnectionsHealth {
  total: number;
  connected: number;
  needsReauth: number;
  error: number;
  items: ConnectionItem[];
}

export interface DashboardResponse {
  workspace: Workspace;
  netWorthCad: number;
  totalAssetsCad: number;
  totalLiabilitiesCad: number;
  liquidCashCad: number;
  totalInvestmentsCad: number;
  usdExposureCad: number;
  netWorthDelta30dCad: number;
  netWorthDelta30dPct: number;
  netWorthHistory: NetWorthHistoryPoint[];
  cashFlowThisMonth: CashFlowMonthSummary;
  budgetSummary: {
    totalBudgetedCad: number;
    totalSpentCad: number;
    buckets: BudgetBucketSummary[];
    topOverspent: Array<{
      category: string;
      categoryId?: string;
      bucket?: string;
      month?: string;
      spentCad: number;
      limitCad: number;
    }>;
  };
  registeredRooms: DashboardRegisteredRoomSummary[];
  accountsSummary: DashboardAccountSummary[];
  recentTransactions: Transaction[];
  connectionsHealth: DashboardConnectionsHealth;
  fxRate: number;
  pendingReviewCount?: number;
  possibleDuplicatesCount?: number;
  firedStockAlertsCount?: number;
  upcomingBillsCount?: number;
}

// ---------------------------------------------------------------------------
// /api/accounts
// ---------------------------------------------------------------------------

export interface AccountsListResponse {
  accounts: DashboardAccountSummary[];
  registeredRooms: DashboardRegisteredRoomSummary[];
  fxRate: number;
}

export interface CreateAccountRequest {
  institution: string;
  name: string;
  mask?: string | null;
  accountClass: AccountClass;
  subtype: AccountSubtype;
  currency: Currency;
  balance: number;
  creditLimit?: number | null;
  apr?: number | null;
  minimumPayment?: number | null;
  isHidden?: boolean;
}

export type UpdateAccountRequest = Partial<CreateAccountRequest>;

export interface AccountResponse {
  account: DashboardAccountSummary;
}

export interface RegisteredRoomsResponse {
  registeredRooms: DashboardRegisteredRoomSummary[];
}

export interface UpsertRegisteredRoomRequest {
  taxYear: number;
  accountType: RegisteredAccountType;
  annualLimit: number;
  carryForwardRoom: number;
  ytdContributions: number;
  ytdWithdrawals?: number;
  ytdMode?: RegisteredYtdMode;
  notes?: string | null;
}

// ---------------------------------------------------------------------------
// /api/transactions
// ---------------------------------------------------------------------------

export interface AuditTagSummary {
  removeCad: number;
  removeCount: number;
  reviewCad: number;
  reviewCount: number;
  okayCad: number;
  okayCount: number;
}

export interface TransactionsQuery {
  search?: string;
  accountId?: string;
  category?: string;
  categories?: string[];
  bucket?: TransactionBucket;
  auditTag?: TransactionAuditTag | 'untagged';
  reviewState?: 'pending' | 'done';
  txId?: string;
  direction?: 'inflow' | 'outflow';
  pendingOnly?: boolean;
  recurringOnly?: boolean;
  importBatchId?: string;
  includeTransfers?: boolean;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface TransactionsListResponse {
  transactions: Transaction[];
  totalCount: number;
  totalOutflowCad: number;
  totalInflowCad: number;
  auditSummary?: AuditTagSummary;
  fxRate: number;
}

export interface CreateTransactionRequest {
  accountId: string;
  date: string;
  description: string;
  merchant?: string;
  amount: number;
  currency?: Currency;
  category?: string;
  bucket?: TransactionBucket;
  auditTag?: TransactionAuditTag | null;
  isTransfer?: boolean;
  isRecurring?: boolean;
  pending?: boolean;
  notes?: string | null;
}

export type UpdateTransactionRequest = Partial<CreateTransactionRequest>;

export interface TransactionResponse {
  transaction: Transaction;
}

export interface SplitTransactionLine {
  amount: number;
  category: string;
  bucket: TransactionBucket;
  notes?: string | null;
}

export interface SplitTransactionRequest {
  splits: SplitTransactionLine[];
}

export interface SplitTransactionResponse {
  transactions: Transaction[];
}

export interface BulkCategorizeRequest {
  ids: string[];
  category: string;
  bucket: TransactionBucket;
  isTransfer?: boolean;
}

export interface BulkCategorizeResponse {
  updatedCount: number;
}

export interface BulkAuditRequest {
  ids: string[];
  auditTag: TransactionAuditTag | null;
}

export interface BulkAuditResponse {
  updatedCount: number;
}

declare module './finance' {
  interface CategorizationRule {
    cleanPayee?: string | null;
    splitPct?: number | null;
    sharedLabel?: string | null;
    isShared?: boolean;
  }

  interface SavingsGoal {
    projectedHitDate?: string | null;
    neededThisMonthCad?: number;
    remainingAmountCad?: number;
    progressPct?: number;
    isOnTrack?: boolean;
    paceStatus?: 'completed' | 'ahead' | 'on_track' | 'behind' | 'no_plan';
  }
}

export interface RulesListResponse {
  rules: CategorizationRule[];
}

export interface CreateRuleRequest {
  pattern: string;
  matchType?: CategorizationRule['matchType'];
  category: string;
  bucket: TransactionBucket;
  merchantOverride?: string | null;
  cleanPayee?: string | null;
  splitPct?: number | null;
  sharedLabel?: string | null;
  isShared?: boolean;
  isTransfer?: boolean;
  priority?: number;
  enabled?: boolean;
}

export type UpdateRuleRequest = Partial<CreateRuleRequest>;

export interface RuleResponse {
  rule: CategorizationRule;
}

export interface ApplyRulesResponse {
  updatedCount: number;
}

// ---------------------------------------------------------------------------
// /api/budget
// ---------------------------------------------------------------------------

export interface BudgetCategoryStatus extends BudgetCategory {
  spentCad: number;
  remainingCad: number;
  utilizationPct: number;
  hasLimitOverride?: boolean;
  prevMonthSpentCad?: number;
  momDeltaPct?: number | null;
  rolloverEnabled?: boolean;
  rolloverInCad?: number;
  availableCad?: number;
  assignedCad?: number;
}

export interface BudgetSixMonthTrendPoint {
  month: string;
  label: string;
  budgetedCad: number;
  spentCad: number;
}

export interface RecurringBill extends RecurringItem {
  daysUntilDue?: number;
  isOverdue?: boolean;
  isDueWithin14Days?: boolean;
}

export interface BudgetOverviewResponse {
  month: string;
  salaryProfile: SalaryProfile | null;
  monthlyGrossCad: number;
  monthlyNetIncomeCad: number;
  actualIncomeThisMonthCad: number;
  totalSpentThisMonthCad: number;
  totalBudgetedCad: number;
  readyToAssignCad?: number;
  totalAssignedCad?: number;
  totalRolloverInCad?: number;
  bucketBreakdown: BudgetBucketSummary[];
  categories: BudgetCategoryStatus[];
  recurringItems: RecurringBill[];
  monthlyRecurringTotalCad: number;
  upcoming14Days?: {
    items: RecurringBill[];
    totalCad: number;
    count: number;
  };
  savingsGoals: SavingsGoal[];
  auditSummary?: AuditTagSummary;
  sixMonthTrend?: BudgetSixMonthTrendPoint[];
}

export interface MoveBudgetMoneyRequest {
  month: string;
  fromCategoryId: string | 'ready_to_assign';
  toCategoryId: string;
  amount: number;
}

export interface MoveBudgetMoneyResponse {
  ok: boolean;
  month: string;
  fromCategoryId: string | 'ready_to_assign';
  toCategoryId: string;
  amount: number;
  readyToAssignCad: number;
}

export interface SetCategoryMonthLimitRequest {
  month: string;
  monthlyLimit: number;
  applyAsDefault?: boolean;
}

export interface CopyMonthLimitsRequest {
  fromMonth: string;
  toMonth: string;
}

export interface CopyMonthLimitsResponse {
  fromMonth: string;
  toMonth: string;
  copiedCount: number;
}

export interface UpsertSalaryProfileRequest {
  name: string;
  payFrequency: PayFrequency;
  grossPerPay: number;
  netPerPay: number;
  deductions: SalaryDeduction[];
  employerMatchPerPay?: number;
  province?: string;
}

export interface CreateBudgetCategoryRequest {
  name: string;
  bucket: TransactionBucket;
  parentId?: string | null;
  monthlyLimit: number;
  rolloverEnabled?: boolean;
  color?: string;
  sortOrder?: number;
}

export type UpdateBudgetCategoryRequest = Partial<CreateBudgetCategoryRequest>;

export interface CreateRecurringItemRequest {
  name: string;
  merchant: string;
  amount: number;
  isIncome?: boolean;
  cadence: RecurringCadence;
  category: string;
  bucket: TransactionBucket;
  nextDueDate: string;
  accountId?: string | null;
  active?: boolean;
}

export type UpdateRecurringItemRequest = Partial<CreateRecurringItemRequest>;

export interface MarkRecurringPaidResponse {
  item: RecurringBill;
  previousDueDate: string;
  nextDueDate: string;
}

export interface AutoDetectRecurringResponse {
  detected: RecurringItem[];
  addedCount: number;
}

export interface BudgetSplitResponse {
  split: BudgetSplitConfig;
  isDefault?: boolean;
  updatedAt?: string | null;
}

export interface CreateSavingsGoalRequest {
  name: string;
  targetAmount: number;
  currentAmount?: number;
  monthlyContribution?: number;
  targetDate?: string | null;
  linkedAccountId?: string | null;
  autoSyncBalance?: boolean;
  priority?: number;
}

export type UpdateSavingsGoalRequest = Partial<CreateSavingsGoalRequest>;

// ---------------------------------------------------------------------------
// /api/investments
// ---------------------------------------------------------------------------

export interface PortfolioPerformancePoint {
  date: string;
  portfolioValueCad: number;
  contributionsCad: number;
  portfolioReturnPct: number;
  sp500ReturnPct: number | null;
  tsxReturnPct: number | null;
}

export interface AllocationSlice {
  key: string;
  label: string;
  valueCad: number;
  pct: number;
}

export type InvestmentsScope = 'personal' | 'household';

export interface InvestmentsHouseholdMemberSummary {
  id: string;
  username: string;
  displayName: string;
  totalPortfolioCad: number;
  totalMarketValueCad: number;
  totalCashCad: number;
}

export interface InvestmentsHouseholdInfo {
  id: string;
  name: string;
  memberCount: number;
  members: InvestmentsHouseholdMemberSummary[];
}

export interface InvestmentsOverviewResponse {
  range: TimeRange;
  scope?: InvestmentsScope;
  household?: InvestmentsHouseholdInfo | null;
  fxRate: number;
  totalMarketValueCad: number;
  totalCashCad: number;
  totalPortfolioCad: number;
  totalCostBasisCad: number;
  unrealizedGainCad: number;
  unrealizedGainPct: number;
  dayChangeCad: number;
  dayChangePct: number;
  estimatedAnnualDividendCad: number;
  portfolioYieldPct: number;
  holdings: EnrichedHolding[];
  investmentAccounts: DashboardAccountSummary[];
  activities: InvestmentActivity[];
  performanceSeries: PortfolioPerformancePoint[];
  allocationByAccountType: AllocationSlice[];
  allocationByAssetClass: AllocationSlice[];
  allocationByCurrency: AllocationSlice[];
  allocationBySector: AllocationSlice[];
  quotes: MarketQuote[];
}

export interface CreateHoldingRequest {
  accountId: string;
  symbol: string;
  name: string;
  quantity: number;
  avgCost: number;
  currency: Currency;
  assetClass: HoldingAssetClass;
  sector: string;
  geography: HoldingGeography;
  targetWeight?: number;
  annualDividendPerShare?: number;
}

export type UpdateHoldingRequest = Partial<CreateHoldingRequest>;

export interface HoldingResponse {
  holding: Holding;
}

export interface RefreshQuotesResponse {
  updatedQuotes: MarketQuote[];
  fxRate: number;
  refreshedAt: string;
  updatedDividendsCount?: number;
}

export interface ContributionRoomBucket {
  accountType: 'tfsa' | 'rrsp' | 'fhsa';
  label: string;
  annualLimit: number;
  carryForwardRoom: number;
  totalRoom: number;
  ytdContributed: number;
  remainingRoom: number;
  utilizationPct: number;
  ytdMode?: RegisteredYtdMode;
  autoYtdContributions?: number;
  ytdWithdrawals?: number;
  accountIds?: string[];
  notes?: string | null;
}

export interface ContributionRoomResponse {
  taxYear: number;
  buckets: ContributionRoomBucket[];
  updatedAt: string;
}

export interface UpdateContributionRoomRequest {
  taxYear?: number;
  buckets: Array<{
    accountType: 'tfsa' | 'rrsp' | 'fhsa';
    annualLimit: number;
    carryForwardRoom: number;
    ytdContributions?: number;
    ytdWithdrawals?: number;
    ytdMode?: RegisteredYtdMode;
    notes?: string | null;
  }>;
}

export interface RebalanceCalculateRequest {
  contributionCad: number;
  allowSells?: boolean;
  accountId?: string | null;
}

export interface RebalanceTradeSuggestion {
  symbol: string;
  name: string;
  currency: Currency;
  currentValueCad: number;
  currentWeightPct: number;
  targetWeightPct: number;
  driftPct: number;
  action: 'buy' | 'sell' | 'hold';
  amountCad: number;
  estimatedShares: number;
  currentPrice: number;
  accountIds?: string[];
  accountNames?: string[];
  holdingIds?: string[];
}

export interface RebalanceCalculateResponse {
  totalPortfolioAfterContributionCad: number;
  contributionCad: number;
  fxRate: number;
  suggestions: RebalanceTradeSuggestion[];
}

export interface UpdateTargetWeightsRequest {
  weights: Array<{
    symbol?: string;
    holdingId?: string;
    targetWeight: number;
  }>;
}

// ---------------------------------------------------------------------------
// /api/planner
// ---------------------------------------------------------------------------

export type PlannerScope = 'personal' | 'household';

export interface PlannerDefaultsResponse {
  activeWorkspace: Workspace;
  scope?: PlannerScope;
  monthlyIncome: number;
  monthlyExpenses: number;
  monthlyContribution: number;
  currentNetWorth: number;
  currentInvested: number;
  currentDebt: number;
  weightedDebtApr: number;
  monthlyDebtPayment: number;
  province?: ProvinceCode;
  salaryProfileId?: string | null;
  employerMatchMonthlyCad?: number;
  debtAccounts?: Array<{
    id: string;
    name: string;
    balanceCad: number;
    apr: number;
  }>;
  balancesByAccountType?: {
    tfsa: number;
    rrsp: number;
    fhsa: number;
    nonReg: number;
    cash: number;
  };
  registeredRooms: DashboardRegisteredRoomSummary[];
  scenarios: PlanningScenario[];
  householdMembers?: HouseholdPlannerMember[];
}

export interface HouseholdPlannerMember {
  id: string;
  username: string;
  displayName: string;
  dateOfBirth?: string | null;
  currentNetWorth: number;
  currentInvested: number;
  currentDebt: number;
  monthlyIncome: number;
  monthlyExpenses: number;
  monthlyContribution: number;
  employerMatchMonthlyCad: number;
  balancesByAccountType: {
    tfsa: number;
    rrsp: number;
    fhsa: number;
    nonReg: number;
    cash: number;
  };
  currentAge: number | null;
  retirementAge: number | null;
  expectedReturnPct: number | null;
  horizonYears: number | null;
  postRetirementConfig: PostRetirementConfig | null;
}

export interface PostRetirementConfigResponse {
  config: PostRetirementConfig | null;
}

export interface PostRetirementScenario {
  id: string;
  name: string;
  config: PostRetirementConfig;
  createdAt: string;
  updatedAt: string;
}

export interface PostRetirementScenariosResponse {
  scenarios: PostRetirementScenario[];
}

export interface PostRetirementScenarioResponse {
  scenario: PostRetirementScenario;
}

export type CreatePlanningScenarioRequest = Omit<
  PlanningScenario,
  'id' | 'workspace' | 'createdAt' | 'updatedAt'
>;

export type UpdatePlanningScenarioRequest = Partial<CreatePlanningScenarioRequest>;

export interface PlanningScenarioResponse {
  scenario: PlanningScenario;
}

// ---------------------------------------------------------------------------
// /api/connections
// ---------------------------------------------------------------------------

export interface CredentialsStatusResponse {
  plaidConfigured: boolean;
  plaidEnv: 'sandbox' | 'development' | 'production';
  plaidClientIdMasked: string | null;
  snaptradeConfigured: boolean;
  snaptradeClientIdMasked: string | null;
  vaultKeyPresent: boolean;
}

export interface SaveCredentialsRequest {
  plaidClientId?: string;
  plaidSecret?: string;
  plaidEnv?: 'sandbox' | 'development' | 'production';
  snaptradeClientId?: string;
  snaptradeConsumerKey?: string;
}

export interface ConnectionsListResponse {
  connections: ConnectionItem[];
  credentials: CredentialsStatusResponse;
}

export interface PlaidLinkTokenRequest {
  mode: 'connect' | 'update';
  connectionId?: string;
}

export interface PlaidLinkTokenResponse {
  linkToken: string;
  expiration: string;
  mode: 'connect' | 'update';
}

export interface PlaidExchangeRequest {
  publicToken: string;
  institutionId?: string;
  institutionName?: string;
}

export interface SnapTradePortalUrlRequest {
  broker?: string;
  connectionPortalVersion?: string;
}

export interface SnapTradePortalUrlResponse {
  redirectUri: string;
}

export interface ConnectionSyncResponse {
  connection: ConnectionItem;
  accountsSynced: number;
  transactionsSynced: number;
  holdingsSynced: number;
  activitiesSynced: number;
  syncedAccountIds?: string[];
  pendingReviewCount?: number;
  dateRange?: { from: string; to: string } | null;
}

export interface ImportPreviewRequest {
  content: string;
  fileName?: string;
  sourceType?: ImportSourceType;
  accountId?: string | null;
}

export type ImportPreviewResponse = ImportPreviewResult;

export interface ImportConfirmRequest {
  accountId: string;
  sourceType: ImportSourceType;
  rows: ImportRow[];
  skipDuplicates?: boolean;
}

export interface ImportConfirmResponse {
  importedTransactions: number;
  importedActivities: number;
  skippedDuplicates: number;
  accountId?: string;
  importBatchId?: string;
  dateRange?: { from: string; to: string } | null;
  pendingReviewCount?: number;
}

export interface AutoSyncRunDetail {
  connectionId: string;
  provider: ConnectionProvider;
  institutionName: string;
  workspace: Workspace;
  status: 'synced' | 'needs_reauth' | 'error';
  accountsSynced: number;
  transactionsSynced: number;
  holdingsSynced: number;
  syncedAccountIds?: string[];
  pendingReviewCount?: number;
  dateRange?: { from: string; to: string } | null;
  error?: string;
}

export interface AutoSyncSummary {
  ranAt: string;
  syncedConnections: number;
  failedConnections: number;
  needsReauth: number;
  quotesRefreshed: boolean;
  details: AutoSyncRunDetail[];
}

export interface AutoSyncStatusResponse {
  enabled: boolean;
  intervalHours: number;
  running: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  eligibleConnections: number;
  lastSummary: AutoSyncSummary | null;
}

export interface UpdateAutoSyncConfigRequest {
  enabled?: boolean;
  intervalHours?: number;
}

export interface AutoSyncRunResponse {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  syncedConnections: number;
  failedConnections: number;
  needsReauth: number;
  quotesRefreshed: boolean;
  details: AutoSyncRunDetail[];
  status: AutoSyncStatusResponse;
}


// ---------------------------------------------------------------------------
// Transactions deep dive: review queue, suggestions, duplicates, saved views
// ---------------------------------------------------------------------------

export interface CategorySuggestion {
  category: string;
  bucket: TransactionBucket;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
}

export interface ReviewQueueItem {
  transaction: Transaction;
  suggestions: CategorySuggestion[];
}

export interface ReviewQueueResponse {
  items: ReviewQueueItem[];
  pendingCount: number;
}

export interface AcceptReviewRequest {
  ids: string[];
  category: string;
  bucket: TransactionBucket;
}

export interface AcceptReviewResponse {
  updatedCount: number;
  pendingCount: number;
}

export interface RulePreviewResponse {
  /** Normalized merchant key the rule would match. */
  merchant: string;
  /** Number of OTHER existing transactions the rule would change. */
  matchCount: number;
}

export interface DuplicatePair {
  id: string;
  a: Transaction;
  b: Transaction;
}

export interface DuplicatesResponse {
  pairs: DuplicatePair[];
}

export interface SavedTransactionView {
  id: string;
  name: string;
  filters: Record<string, string | boolean | undefined>;
  builtIn?: boolean;
}

export interface SavedViewsResponse {
  views: SavedTransactionView[];
}
