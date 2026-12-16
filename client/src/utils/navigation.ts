export function getMonthRangeForDate(isoDate: string): { from: string; to: string } | null {
  const match = /^(\d{4})-(\d{2})/.exec(isoDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const ym = `${match[1]}-${match[2]}`;
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(daysInMonth).padStart(2, '0')}`,
  };
}

function setStr(params: URLSearchParams, key: string, value?: string | null): void {
  if (value === undefined || value === null) return;
  const trimmed = value.trim();
  if (trimmed !== '') {
    params.set(key, trimmed);
  }
}

function setNum(params: URLSearchParams, key: string, value?: number | null): void {
  if (typeof value === 'number' && Number.isFinite(value)) {
    params.set(key, String(value));
  }
}

function setFlag(params: URLSearchParams, key: string, value?: boolean | null): void {
  if (value === true) {
    params.set(key, '1');
  }
}

function setBool(params: URLSearchParams, key: string, value?: boolean | null): void {
  if (value === true) {
    params.set(key, '1');
  } else if (value === false) {
    params.set(key, '0');
  }
}

function setList(params: URLSearchParams, key: string, values?: readonly string[] | null): void {
  if (!values || values.length === 0) return;
  const cleaned = values.map((v) => v.trim()).filter(Boolean);
  if (cleaned.length > 0) {
    params.set(key, cleaned.join(','));
  }
}

function buildHref(path: string, params: URLSearchParams, hash?: string | null): string {
  const query = params.toString();
  const cleanHash = hash?.trim().replace(/^#+/, '') ?? '';
  const hashSuffix = cleanHash ? `#${cleanHash}` : '';
  return query ? `${path}?${query}${hashSuffix}` : `${path}${hashSuffix}`;
}

export interface TransactionHrefInput {
  id: string;
  date?: string | null;
  isTransfer?: boolean;
  hash?: string;
}

export function buildTransactionHref(tx: TransactionHrefInput): string {
  const params = new URLSearchParams();
  setStr(params, 'txId', tx.id);
  const range = tx.date ? getMonthRangeForDate(tx.date) : null;
  if (range) {
    params.set('from', range.from);
    params.set('to', range.to);
  }
  if (tx.isTransfer) {
    params.set('includeTransfers', '1');
  }
  return buildHref('/transactions', params, tx.hash);
}

export interface OverviewHrefOptions {
  hash?: string;
}

export function buildOverviewHref(opts?: OverviewHrefOptions): string {
  return buildHref('/', new URLSearchParams(), opts?.hash);
}

export interface BankingHrefOptions {
  accountId?: string;
  highlightId?: string;
  section?: 'cash' | 'credit' | 'activity';
  institution?: string;
  hash?: string;
}

export function buildBankingHref(opts?: BankingHrefOptions): string {
  const params = new URLSearchParams();
  if (opts) {
    setStr(params, 'accountId', opts.accountId);
    setStr(params, 'highlightId', opts.highlightId);
    setStr(params, 'section', opts.section);
    setStr(params, 'institution', opts.institution);
  }
  return buildHref('/banking', params, opts?.hash);
}

export interface AccountsHrefOptions {
  tab?: 'accounts' | 'sync' | 'import';
  accountId?: string;
  editAccountId?: string;
  class?: string;
  group?: 'assets' | 'liabilities';
  connectionId?: string;
  status?: 'connected' | 'needs_reauth' | 'error';
  section?: 'rooms';
  room?: 'tfsa' | 'rrsp' | 'fhsa';
  editRoom?: 'tfsa' | 'rrsp' | 'fhsa';
  add?: boolean;
  source?: string;
  provider?: string;
  showHidden?: boolean;
  hash?: string;
}

export function buildAccountsHref(opts?: AccountsHrefOptions): string {
  const params = new URLSearchParams();
  if (opts) {
    setStr(params, 'tab', opts.tab);
    setStr(params, 'accountId', opts.accountId);
    setStr(params, 'editAccountId', opts.editAccountId);
    setStr(params, 'class', opts.class);
    setStr(params, 'group', opts.group);
    setStr(params, 'connectionId', opts.connectionId);
    setStr(params, 'status', opts.status);
    setStr(params, 'section', opts.section);
    setStr(params, 'room', opts.room);
    setStr(params, 'editRoom', opts.editRoom);
    setFlag(params, 'add', opts.add);
    setStr(params, 'source', opts.source);
    setStr(params, 'provider', opts.provider);
    setFlag(params, 'showHidden', opts.showHidden);
  }
  return buildHref('/accounts', params, opts?.hash);
}

export interface BudgetHrefOptions {
  tab?: 'overview' | 'categories' | 'bills' | 'salary';
  month?: string;
  bucket?: 'all' | 'needs' | 'wants' | 'savings';
  status?: 'all' | 'over' | 'watch';
  search?: string;
  categoryId?: string;
  category?: string;
  editLimit?: boolean;
  excludeAudit?: string;
  billId?: string;
  goalId?: string;
  section?: 'split' | 'upcoming' | 'trend' | 'goals' | 'recurring';
  editSplit?: boolean;
  editSalary?: boolean;
  hash?: string;
}

export function buildBudgetHref(opts?: BudgetHrefOptions): string {
  const params = new URLSearchParams();
  if (opts) {
    setStr(params, 'tab', opts.tab);
    setStr(params, 'month', opts.month);
    setStr(params, 'bucket', opts.bucket);
    setStr(params, 'status', opts.status);
    setStr(params, 'search', opts.search);
    setStr(params, 'categoryId', opts.categoryId);
    setStr(params, 'category', opts.category);
    setFlag(params, 'editLimit', opts.editLimit);
    setStr(params, 'excludeAudit', opts.excludeAudit);
    setStr(params, 'billId', opts.billId);
    setStr(params, 'goalId', opts.goalId);
    setStr(params, 'section', opts.section);
    setFlag(params, 'editSplit', opts.editSplit);
    setFlag(params, 'editSalary', opts.editSalary);
  }
  return buildHref('/budget', params, opts?.hash);
}

export interface TransactionsHrefOptions {
  search?: string;
  accountId?: string;
  category?: string;
  categories?: string[];
  bucket?: string;
  auditTag?: 'remove' | 'review' | 'okay';
  from?: string;
  to?: string;
  month?: string;
  direction?: 'inflow' | 'outflow';
  includeTransfers?: boolean;
  reviewState?: 'pending' | 'done';
  review?: boolean;
  duplicates?: boolean;
  rules?: boolean;
  rulePattern?: string;
  categoriesModal?: boolean;
  add?: boolean;
  pending?: boolean;
  recurring?: boolean;
  txId?: string;
  importBatchId?: string;
  view?: string;
  hash?: string;
}

export function buildTransactionsHref(opts?: TransactionsHrefOptions): string {
  const params = new URLSearchParams();
  if (opts) {
    setStr(params, 'search', opts.search);
    setStr(params, 'accountId', opts.accountId);
    setStr(params, 'category', opts.category);
    setList(params, 'categories', opts.categories);
    setStr(params, 'bucket', opts.bucket);
    setStr(params, 'auditTag', opts.auditTag);
    setStr(params, 'from', opts.from);
    setStr(params, 'to', opts.to);
    setStr(params, 'month', opts.month);
    setStr(params, 'direction', opts.direction);
    setBool(params, 'includeTransfers', opts.includeTransfers);
    setStr(params, 'reviewState', opts.reviewState);
    setFlag(params, 'review', opts.review);
    setFlag(params, 'duplicates', opts.duplicates);
    setFlag(params, 'rules', opts.rules);
    setStr(params, 'rulePattern', opts.rulePattern);
    setFlag(params, 'categoriesModal', opts.categoriesModal);
    setFlag(params, 'add', opts.add);
    setFlag(params, 'pending', opts.pending);
    setFlag(params, 'recurring', opts.recurring);
    setStr(params, 'txId', opts.txId);
    setStr(params, 'importBatchId', opts.importBatchId);
    setStr(params, 'view', opts.view);
  }
  return buildHref('/transactions', params, opts?.hash);
}

export interface InvestmentsHrefOptions {
  accountId?: string;
  symbol?: string;
  action?: 'add';
  name?: string;
  currency?: string;
  price?: number;
  sector?: string;
  section?: 'performance' | 'allocation' | 'holdings' | 'rebalance' | 'lower' | 'tax';
  tab?: 'dividends' | 'contribution' | 'activity';
  range?: string;
  from?: string;
  to?: string;
  perfMode?: 'value' | 'benchmark';
  angle?: string;
  slice?: string;
  assetClass?: string;
  accountType?: string;
  activityType?: string;
  activitySearch?: string;
  activityAccountId?: string;
  activityMonth?: string;
  rebalanceAccountId?: string;
  rebalanceMode?: 'buy_only' | 'full';
  rebalanceContribution?: number;
  taxYear?: number;
  hash?: string;
}

export function buildInvestmentsHref(opts?: InvestmentsHrefOptions): string {
  const params = new URLSearchParams();
  if (opts) {
    setStr(params, 'accountId', opts.accountId);
    setStr(params, 'symbol', opts.symbol);
    setStr(params, 'action', opts.action);
    setStr(params, 'name', opts.name);
    setStr(params, 'currency', opts.currency);
    setNum(params, 'price', opts.price);
    setStr(params, 'sector', opts.sector);
    setStr(params, 'section', opts.section);
    setStr(params, 'tab', opts.tab);
    setStr(params, 'range', opts.range);
    setStr(params, 'from', opts.from);
    setStr(params, 'to', opts.to);
    setStr(params, 'perfMode', opts.perfMode);
    setStr(params, 'angle', opts.angle);
    setStr(params, 'slice', opts.slice);
    setStr(params, 'assetClass', opts.assetClass);
    setStr(params, 'accountType', opts.accountType);
    setStr(params, 'activityType', opts.activityType);
    setStr(params, 'activitySearch', opts.activitySearch);
    setStr(params, 'activityAccountId', opts.activityAccountId);
    setStr(params, 'activityMonth', opts.activityMonth);
    setStr(params, 'rebalanceAccountId', opts.rebalanceAccountId);
    setStr(params, 'rebalanceMode', opts.rebalanceMode);
    setNum(params, 'rebalanceContribution', opts.rebalanceContribution);
    setNum(params, 'taxYear', opts.taxYear);
  }
  return buildHref('/investments', params, opts?.hash);
}

export interface StocksHrefOptions {
  symbol?: string;
  tab?: 'chart' | 'position' | 'stats' | 'news' | 'plan';
  range?: string;
  from?: string;
  to?: string;
  compare?: string[];
  benchmarks?: string[];
  q?: string;
  region?: 'all' | 'ca' | 'us' | 'intl';
  hash?: string;
}

export function buildStocksHref(opts?: StocksHrefOptions): string {
  const params = new URLSearchParams();
  if (opts) {
    setStr(params, 'symbol', opts.symbol);
    setStr(params, 'tab', opts.tab);
    setStr(params, 'range', opts.range);
    setStr(params, 'from', opts.from);
    setStr(params, 'to', opts.to);
    setList(params, 'compare', opts.compare);
    setList(params, 'benchmarks', opts.benchmarks);
    setStr(params, 'q', opts.q);
    setStr(params, 'region', opts.region);
  }
  return buildHref('/stocks', params, opts?.hash);
}

export interface PlannerHrefOptions {
  phase?: 'retirement' | 'post-retirement';
  scenario?: string;
  compare?: string[];
  mode?: 'real' | 'nominal';
  horizon?: number;
  range?: boolean;
  vol?: number;
  focus?: 'debt' | 'fire' | 'contributions' | 'milestones' | 'risk' | 'schedule';
  extraDebt?: number;
  extraSavings?: number;
  hash?: string;
}

export function buildPlannerHref(opts?: PlannerHrefOptions): string {
  const params = new URLSearchParams();
  if (opts) {
    setStr(params, 'phase', opts.phase);
    setStr(params, 'scenario', opts.scenario);
    setList(params, 'compare', opts.compare);
    setStr(params, 'mode', opts.mode);
    setNum(params, 'horizon', opts.horizon);
    setFlag(params, 'range', opts.range);
    setNum(params, 'vol', opts.vol);
    setStr(params, 'focus', opts.focus);
    setNum(params, 'extraDebt', opts.extraDebt);
    setNum(params, 'extraSavings', opts.extraSavings);
  }
  return buildHref('/planner', params, opts?.hash);
}

export interface SettingsHrefOptions {
  section?:
    | 'remote'
    | 'workspace'
    | 'preferences'
    | 'fx'
    | 'fhsa'
    | 'profiles'
    | 'profile'
    | 'household'
    | 'security'
    | 'audit'
    | 'backup'
    | 'drive'
    | 'hub';
  guide?: 'tailscale' | 'cloud';
  hash?: string;
}

export function buildSettingsHref(opts?: SettingsHrefOptions): string {
  const params = new URLSearchParams();
  if (opts) {
    setStr(params, 'section', opts.section);
    setStr(params, 'guide', opts.guide);
  }
  return buildHref('/settings', params, opts?.hash);
}

export interface FeaturesHrefOptions {
  q?: string;
  category?: string;
  visual?: boolean;
  feature?: string;
  hash?: string;
}

export function buildFeaturesHref(opts?: FeaturesHrefOptions): string {
  const params = new URLSearchParams();
  if (opts) {
    setStr(params, 'q', opts.q);
    setStr(params, 'category', opts.category);
    setFlag(params, 'visual', opts.visual);
    setStr(params, 'feature', opts.feature);
  }
  return buildHref('/features', params, opts?.hash);
}

