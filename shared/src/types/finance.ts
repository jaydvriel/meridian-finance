import type { PostRetirementInputs } from '../simulation/postRetirement';

export type Workspace = 'demo' | 'live';
export type Currency = 'CAD' | 'USD';
export type ThemeMode = 'light' | 'dark' | 'auto';

export type ProvinceCode =
  | 'AB'
  | 'BC'
  | 'MB'
  | 'NB'
  | 'NL'
  | 'NS'
  | 'NT'
  | 'NU'
  | 'ON'
  | 'PE'
  | 'QC'
  | 'SK'
  | 'YT';

export interface BudgetSplitConfig {
  needs: number;
  wants: number;
  savings: number;
}

export interface PostRetirementConfig {
  inputs: PostRetirementInputs;
  /** When true, custom starting balances and defaults stay locked from Retirement tab auto-sync. */
  locked: boolean;
  /** Optional granular field locks synced from Retirement tab defaults. */
  lockedFields?: Array<'startingBalances' | 'retirementAge' | 'monthlySpendingCad' | 'inflationPct'>;
  valuationMode?: 'real' | 'nominal';
  updatedAt?: string;
}

export type AccountClass = 'banking' | 'credit' | 'investment' | 'liability' | 'asset';

export type AccountSubtype =
  | 'chequing'
  | 'savings'
  | 'credit_card'
  | 'tfsa'
  | 'rrsp'
  | 'fhsa'
  | 'non_reg'
  | 'resp'
  | 'mortgage'
  | 'loan'
  | 'loc'
  | 'property'
  | 'other';

export type TransactionBucket = 'needs' | 'wants' | 'savings' | 'income' | 'transfer';
export type TransactionAuditTag = 'remove' | 'review' | 'okay';

export type TimeRange = '1D' | '1W' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL';

export type ImportSourceType = 'nbc_csv' | 'nbc_ofx' | 'nbdb_csv' | 'generic_csv';

export type DataSource = 'manual' | 'plaid' | 'snaptrade' | 'import' | 'seed';

export interface Account {
  id: string;
  workspace: Workspace;
  connectionId: string | null;
  externalAccountId: string | null;
  institution: string;
  name: string;
  mask: string | null;
  accountClass: AccountClass;
  subtype: AccountSubtype;
  currency: Currency;
  /**
   * Signed native-currency balance.
   * Banking/assets are positive; credit cards/loans/liabilities are negative.
   * For investment accounts, represents uninvested cash balance (holdings are stored in `holdings`).
   */
  balance: number;
  creditLimit: number | null;
  apr: number | null;
  minimumPayment: number | null;
  isHidden: boolean;
  source: DataSource;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Transaction {
  id: string;
  workspace: Workspace;
  accountId: string;
  externalTxId: string | null;
  /** ISO date YYYY-MM-DD */
  date: string;
  description: string;
  merchant: string;
  /** Signed amount in account currency: negative = outflow/expense, positive = inflow/income */
  amount: number;
  currency: Currency;
  amountCad: number;
  category: string;
  bucket: TransactionBucket;
  auditTag?: TransactionAuditTag | null;
  /** Cleaned merchant name for display; `merchant`/`description` keep the original bank text. */
  displayMerchant?: string | null;
  /** 'pending' = in the Needs review queue, 'done' = reviewed, null = not applicable. */
  reviewState?: 'pending' | 'done' | null;
  duplicateDismissed?: boolean;
  /** Computed on list responses only. */
  isPossibleDuplicate?: boolean;
  isTransfer: boolean;
  transferPairId: string | null;
  transferPairDate?: string | null;
  transferPairAccountId?: string | null;
  accountName?: string;
  isRecurring: boolean;
  pending: boolean;
  notes: string | null;
  source: DataSource;
  importBatchId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type HoldingAssetClass = 'equity' | 'fixed_income' | 'cash_equiv' | 'reit' | 'crypto' | 'other';
export type HoldingGeography = 'Canada' | 'US' | 'International' | 'Global';

export interface Holding {
  id: string;
  workspace: Workspace;
  accountId: string;
  symbol: string;
  name: string;
  quantity: number;
  avgCost: number;
  currency: Currency;
  assetClass: HoldingAssetClass;
  sector: string;
  geography: HoldingGeography;
  /** Target portfolio weight from 0 to 100 */
  targetWeight: number;
  annualDividendPerShare: number;
  source: DataSource;
  createdAt: string;
  updatedAt: string;
}

export interface EnrichedHolding extends Holding {
  currentPrice: number;
  previousClose: number;
  dayChangePct: number;
  marketValue: number;
  marketValueCad: number;
  costBasis: number;
  costBasisCad: number;
  unrealizedGain: number;
  unrealizedGainCad: number;
  unrealizedGainPct: number;
  actualWeight: number;
  weightDrift: number;
  estimatedAnnualDividendCad: number;
  accountName: string;
  accountSubtype: AccountSubtype;
}

export type InvestmentActivityType =
  | 'buy'
  | 'sell'
  | 'dividend'
  | 'deposit'
  | 'withdrawal'
  | 'fee'
  | 'interest'
  | 'split';

export interface InvestmentActivity {
  id: string;
  workspace: Workspace;
  accountId: string;
  date: string;
  type: InvestmentActivityType;
  symbol: string | null;
  description: string;
  quantity: number | null;
  price: number | null;
  amount: number;
  currency: Currency;
  amountCad?: number;
  accountName?: string;
  fees: number;
  externalActivityId: string | null;
  source: DataSource;
  createdAt: string;
}

export interface MarketQuote {
  symbol: string;
  name: string;
  price: number;
  previousClose: number;
  changePct: number;
  currency: Currency;
  assetType: 'etf' | 'equity' | 'fx' | 'index';
  source: 'yahoo' | 'bank_of_canada' | 'seed' | 'manual';
  fetchedAt: string;
}

export interface BenchmarkPoint {
  symbol: string;
  date: string;
  close: number;
}

export interface PortfolioSnapshot {
  id: string;
  workspace: Workspace;
  date: string;
  totalValueCad: number;
  contributionsCad: number;
  cashCad: number;
  fxRate: number;
}

export interface SalaryDeduction {
  id: string;
  label: string;
  amount: number;
  kind: 'tax' | 'statutory' | 'benefit' | 'retirement_match' | 'other';
  isEmployerMatch?: boolean;
}

export type PayFrequency = 'weekly' | 'biweekly' | 'semimonthly' | 'monthly';

export interface SalaryProfile {
  id: string;
  workspace: Workspace;
  name: string;
  payFrequency: PayFrequency;
  grossPerPay: number;
  netPerPay: number;
  deductions: SalaryDeduction[];
  employerMatchPerPay: number;
  province: string;
  updatedAt: string;
}

export interface BudgetCategory {
  id: string;
  workspace: Workspace;
  name: string;
  bucket: TransactionBucket;
  parentId?: string | null;
  monthlyLimit: number;
  color: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface CategorizationRule {
  id: string;
  workspace: Workspace;
  pattern: string;
  matchType: 'contains' | 'starts_with' | 'regex';
  category: string;
  bucket: TransactionBucket;
  merchantOverride: string | null;
  isTransfer: boolean;
  priority: number;
  enabled: boolean;
  createdAt: string;
}

export type RecurringCadence = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'annual';

export interface RecurringItem {
  id: string;
  workspace: Workspace;
  name: string;
  merchant: string;
  amount: number;
  isIncome: boolean;
  cadence: RecurringCadence;
  category: string;
  bucket: TransactionBucket;
  nextDueDate: string;
  lastSeenDate: string | null;
  accountId: string | null;
  active: boolean;
  autoDetected: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SavingsGoal {
  id: string;
  workspace: Workspace;
  name: string;
  targetAmount: number;
  currentAmount: number;
  monthlyContribution: number;
  targetDate: string | null;
  linkedAccountId: string | null;
  autoSyncBalance?: boolean;
  linkedAccountBalanceCad?: number | null;
  priority: number;
  createdAt: string;
  updatedAt: string;
}

export type RegisteredAccountType = 'tfsa' | 'rrsp' | 'fhsa';
export type RegisteredYtdMode = 'auto' | 'manual';

export interface RegisteredRoom {
  id: string;
  workspace: Workspace;
  taxYear: number;
  accountType: RegisteredAccountType;
  annualLimit: number;
  carryForwardRoom: number;
  ytdContributions: number;
  ytdWithdrawals: number;
  ytdMode?: RegisteredYtdMode;
  autoYtdContributions?: number;
  accountIds?: string[];
  notes: string | null;
  updatedAt: string;
}

export type ConnectionProvider = 'plaid' | 'snaptrade';
export type ConnectionStatus = 'connected' | 'needs_reauth' | 'error' | 'disconnected';

export interface ConnectionItem {
  id: string;
  workspace: Workspace;
  provider: ConnectionProvider;
  institutionName: string;
  institutionId: string | null;
  status: ConnectionStatus;
  lastSyncAt: string | null;
  lastError: string | null;
  accountCount: number;
  accountIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PlanningScenario {
  id: string;
  workspace: Workspace;
  name: string;
  description: string;
  monthlyIncome: number;
  monthlyExpenses: number;
  monthlyContribution: number;
  currentNetWorth: number;
  currentInvested: number;
  currentDebt: number;
  debtApr: number;
  monthlyDebtPayment: number;
  expectedReturnPct: number;
  inflationPct: number;
  horizonYears: number;
  extraMonthlySavings: number;
  extraDebtPayment: number;
  tfsaAnnualContribution: number;
  rrspAnnualContribution: number;
  fhsaAnnualContribution: number;
  safeWithdrawalRatePct?: number;
  annualRetirementSpending?: number | null;
  retirementAge: number | null;
  currentAge: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImportRow {
  rowIndex: number;
  date: string;
  description: string;
  merchant: string;
  amount: number;
  currency: Currency;
  category: string;
  bucket: TransactionBucket;
  isTransfer: boolean;
  duplicateOfId: string | null;
  isDuplicate: boolean;
  selected: boolean;
  activityType?: InvestmentActivityType | null;
  symbol?: string | null;
  quantity?: number | null;
  price?: number | null;
}

export interface ImportPreviewResult {
  sourceType: ImportSourceType;
  detectedFormatLabel: string;
  accountId: string | null;
  rows: ImportRow[];
  totalRows: number;
  duplicateCount: number;
  warnings: string[];
}

export interface BackupPayload {
  version: 1;
  exportedAt: string;
  workspace: Workspace;
  preferences?: {
    theme: ThemeMode;
    privacyBlur: boolean;
    fxOverride: number | null;
    fhsaEligible?: boolean;
    province?: ProvinceCode;
    budgetSplit?: BudgetSplitConfig;
  };
  accounts: Account[];
  transactions: Transaction[];
  holdings: Holding[];
  investmentActivities: InvestmentActivity[];
  portfolioSnapshots: PortfolioSnapshot[];
  salaryProfiles: SalaryProfile[];
  budgetCategories: BudgetCategory[];
  budgetCategoryLimits?: Array<{
    categoryId: string;
    month: string;
    monthlyLimit: number;
    updatedAt: string;
  }>;
  categorizationRules: CategorizationRule[];
  recurringItems: RecurringItem[];
  savingsGoals: SavingsGoal[];
  registeredRooms: RegisteredRoom[];
  planningScenarios: PlanningScenario[];
  postRetirementConfig?: PostRetirementConfig | null;
  stockPlans?: Array<{
    symbol: string;
    targetBuy: number | null;
    targetSell: number | null;
    thesis: string;
    tags: string[];
    updatedAt: string;
  }>;
  stockAlerts?: Array<{
    id: string;
    symbol: string;
    kind: string;
    threshold: number;
    triggeredAt: string | null;
    triggeredDetail: string | null;
    createdAt: string;
  }>;
}
