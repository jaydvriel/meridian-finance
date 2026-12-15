import type { DatabaseSync } from 'node:sqlite';
import { runInTransaction } from './connection';
import { initSchema } from './schema';
import { cleanMerchantName } from '@shared/analytics/merchantCleaner';
import { encryptSecret } from '../security/vault';
import type {
  AccountClass,
  AccountSubtype,
  Currency,
  HoldingAssetClass,
  HoldingGeography,
  InvestmentActivityType,
  PayFrequency,
  RecurringCadence,
  RegisteredAccountType,
  SalaryDeduction,
  TransactionBucket,
  Workspace,
} from '@shared/types/finance';

const SEED_NOW = '2026-12-11T17:00:00.000Z';
const FX_USDCAD = 1.385;

// Deterministic IDs for demo workspace so resetDemoWorkspace is clean and repeatable
const ACC_IDS = {
  chequing: 'demo-acc-nbc-chequing',
  hisa: 'demo-acc-nbc-hisa',
  mastercard: 'demo-acc-nbc-mc',
  autoLoan: 'demo-acc-nbc-auto',
  tfsa: 'demo-acc-nbdb-tfsa',
  rrspCad: 'demo-acc-nbdb-rrsp-cad',
  rrspUsd: 'demo-acc-nbdb-rrsp-usd',
  fhsa: 'demo-acc-nbdb-fhsa',
  nonReg: 'demo-acc-nbdb-nonreg',
} as const;

const CONN_IDS = {
  nbc: 'demo-conn-nbc-plaid',
  nbdb: 'demo-conn-nbdb-snaptrade',
} as const;

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function upsertSettingIfMissing(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`,
  ).run(key, value, SEED_NOW);
}

function seedMarketQuotesAndBenchmarks(db: DatabaseSync): void {
  const quotes: Array<{
    symbol: string;
    name: string;
    price: number;
    previousClose: number;
    currency: Currency;
    assetType: 'etf' | 'equity' | 'fx' | 'index';
    source: string;
  }> = [
    {
      symbol: 'XEQT.TO',
      name: 'iShares Core Equity ETF Portfolio',
      price: 34.8,
      previousClose: 34.55,
      currency: 'CAD',
      assetType: 'etf',
      source: 'seed',
    },
    {
      symbol: 'VFV.TO',
      name: 'Vanguard S&P 500 Index ETF',
      price: 144.2,
      previousClose: 143.1,
      currency: 'CAD',
      assetType: 'etf',
      source: 'seed',
    },
    {
      symbol: 'VDY.TO',
      name: 'Vanguard FTSE Canadian High Dividend Yield ETF',
      price: 49.6,
      previousClose: 49.35,
      currency: 'CAD',
      assetType: 'etf',
      source: 'seed',
    },
    {
      symbol: 'CASH.TO',
      name: 'Global X High Interest Savings ETF',
      price: 50.04,
      previousClose: 50.03,
      currency: 'CAD',
      assetType: 'etf',
      source: 'seed',
    },
    {
      symbol: 'NA.TO',
      name: 'National Bank of Canada',
      price: 138.4,
      previousClose: 137.5,
      currency: 'CAD',
      assetType: 'equity',
      source: 'seed',
    },
    {
      symbol: 'MSFT',
      name: 'Microsoft Corporation',
      price: 438.5,
      previousClose: 435.1,
      currency: 'USD',
      assetType: 'equity',
      source: 'seed',
    },
    {
      symbol: 'AAPL',
      name: 'Apple Inc.',
      price: 236.0,
      previousClose: 234.4,
      currency: 'USD',
      assetType: 'equity',
      source: 'seed',
    },
    {
      symbol: 'FXUSDCAD',
      name: 'USD/CAD Exchange Rate',
      price: FX_USDCAD,
      previousClose: 1.381,
      currency: 'CAD',
      assetType: 'fx',
      source: 'bank_of_canada',
    },
    {
      symbol: '^GSPC',
      name: 'S&P 500 Index',
      price: 6145.2,
      previousClose: 6118.4,
      currency: 'USD',
      assetType: 'index',
      source: 'seed',
    },
    {
      symbol: '^GSPTSE',
      name: 'S&P/TSX Composite Index',
      price: 25480.6,
      previousClose: 25390.1,
      currency: 'CAD',
      assetType: 'index',
      source: 'seed',
    },
  ];

  const quoteStmt = db.prepare(`
    INSERT OR IGNORE INTO market_quotes
      (symbol, name, price, previous_close, change_pct, currency, asset_type, source, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const q of quotes) {
    const changePct = round2(((q.price - q.previousClose) / q.previousClose) * 100);
    quoteStmt.run(
      q.symbol,
      q.name,
      q.price,
      q.previousClose,
      changePct,
      q.currency,
      q.assetType,
      q.source,
      SEED_NOW,
    );
  }

  // Generate 15 months of deterministic benchmark points up to 2026-12-11
  const dates = generateTimelineDates('2025-09-15', '2026-12-11');
  const benchStmt = db.prepare(`
    INSERT OR IGNORE INTO benchmark_history (symbol, date, close) VALUES (?, ?, ?)
  `);

  const totalSteps = dates.length - 1;
  for (let i = 0; i < dates.length; i += 1) {
    const t = totalSteps > 0 ? i / totalSteps : 1;
    // ^GSPC rises from ~5320 to 6145.20 with realistic pullbacks
    const spWave = Math.sin(i * 0.42) * 58 + Math.cos(i * 0.17) * 42;
    const spClose =
      i === totalSteps ? 6145.2 : round2(5320 + t * (6145.2 - 5320) + spWave * (1 - t * 0.45));

    // ^GSPTSE rises from ~22650 to 25480.60
    const tsxWave = Math.sin(i * 0.37 + 0.8) * 210 + Math.cos(i * 0.19) * 145;
    const tsxClose =
      i === totalSteps ? 25480.6 : round2(22650 + t * (25480.6 - 22650) + tsxWave * (1 - t * 0.45));

    benchStmt.run('^GSPC', dates[i], spClose);
    benchStmt.run('^GSPTSE', dates[i], tsxClose);
  }
}

function generateTimelineDates(startIso: string, endIso: string): string[] {
  const dates: string[] = [];
  let cursor = startIso;
  const recentCutoff = addDays(endIso, -35);

  while (cursor < endIso) {
    dates.push(cursor);
    cursor = cursor >= recentCutoff ? addDays(cursor, 1) : addDays(cursor, 4);
  }
  if (dates[dates.length - 1] !== endIso) {
    dates.push(endIso);
  }
  return dates;
}

function seedCategorizationRulesForWorkspace(db: DatabaseSync, workspace: Workspace): void {
  const rules: Array<{
    key: string;
    pattern: string;
    matchType: 'contains' | 'starts_with' | 'regex';
    category: string;
    bucket: TransactionBucket;
    merchantOverride: string | null;
    isTransfer: number;
    priority: number;
  }> = [
    { key: 'iga', pattern: 'IGA', matchType: 'contains', category: 'Groceries', bucket: 'needs', merchantOverride: 'IGA', isTransfer: 0, priority: 10 },
    { key: 'costco', pattern: 'COSTCO', matchType: 'contains', category: 'Groceries', bucket: 'needs', merchantOverride: 'Costco', isTransfer: 0, priority: 10 },
    { key: 'metro', pattern: 'METRO', matchType: 'contains', category: 'Groceries', bucket: 'needs', merchantOverride: 'Metro', isTransfer: 0, priority: 15 },
    { key: 'provigo', pattern: 'PROVIGO', matchType: 'contains', category: 'Groceries', bucket: 'needs', merchantOverride: 'Provigo', isTransfer: 0, priority: 15 },
    { key: 'hydro', pattern: 'HYDRO-QUEBEC', matchType: 'contains', category: 'Utilities', bucket: 'needs', merchantOverride: 'Hydro-Québec', isTransfer: 0, priority: 10 },
    { key: 'bell', pattern: 'BELL CANADA', matchType: 'contains', category: 'Utilities', bucket: 'needs', merchantOverride: 'Bell Canada', isTransfer: 0, priority: 10 },
    { key: 'stm', pattern: 'STM OPUS', matchType: 'contains', category: 'Transit', bucket: 'needs', merchantOverride: 'STM Opus', isTransfer: 0, priority: 10 },
    { key: 'loyer', pattern: 'LOYER', matchType: 'contains', category: 'Housing & Rent', bucket: 'needs', merchantOverride: 'Plateau Mont-Royal Rent', isTransfer: 0, priority: 10 },
    { key: 'auto', pattern: 'PRELEVEMENT AUTO', matchType: 'contains', category: 'Debt Payment', bucket: 'needs', merchantOverride: 'NBC Auto Loan', isTransfer: 0, priority: 15 },
    { key: 'pharmaprix', pattern: 'PHARMAPRIX', matchType: 'contains', category: 'Healthcare', bucket: 'needs', merchantOverride: 'Pharmaprix', isTransfer: 0, priority: 20 },
    { key: 'jeancoutu', pattern: 'JEAN COUTU', matchType: 'contains', category: 'Healthcare', bucket: 'needs', merchantOverride: 'Jean Coutu', isTransfer: 0, priority: 20 },
    { key: 'tims', pattern: 'TIM HORTONS', matchType: 'contains', category: 'Dining & Coffee', bucket: 'wants', merchantOverride: 'Tim Hortons', isTransfer: 0, priority: 20 },
    { key: 'bistro', pattern: 'BISTRO ST-LAURENT', matchType: 'contains', category: 'Dining & Coffee', bucket: 'wants', merchantOverride: 'Bistro St-Laurent', isTransfer: 0, priority: 20 },
    { key: 'saq', pattern: 'SAQ', matchType: 'contains', category: 'Entertainment', bucket: 'wants', merchantOverride: 'SAQ', isTransfer: 0, priority: 20 },
    { key: 'spotify', pattern: 'SPOTIFY', matchType: 'contains', category: 'Subscriptions', bucket: 'wants', merchantOverride: 'Spotify Canada', isTransfer: 0, priority: 20 },
    { key: 'netflix', pattern: 'NETFLIX', matchType: 'contains', category: 'Subscriptions', bucket: 'wants', merchantOverride: 'Netflix Canada', isTransfer: 0, priority: 20 },
    { key: 'simons', pattern: 'SIMONS', matchType: 'contains', category: 'Shopping', bucket: 'wants', merchantOverride: 'Simons', isTransfer: 0, priority: 25 },
    { key: 'canadiantire', pattern: 'CANADIAN TIRE', matchType: 'contains', category: 'Shopping', bucket: 'wants', merchantOverride: 'Canadian Tire', isTransfer: 0, priority: 25 },
    { key: 'nbdb_trf', pattern: 'NBDB', matchType: 'contains', category: 'Investment Transfer', bucket: 'transfer', merchantOverride: 'NBDB Transfer', isTransfer: 1, priority: 5 },
    { key: 'cc_pay', pattern: 'PAIEMENT MASTERCARD', matchType: 'contains', category: 'Credit Card Payment', bucket: 'transfer', merchantOverride: 'NBC Mastercard Payment', isTransfer: 1, priority: 5 },
    { key: 'payroll', pattern: 'PAIE EMPLOYEUR', matchType: 'contains', category: 'Payroll', bucket: 'income', merchantOverride: 'Employeur Tech Montréal', isTransfer: 0, priority: 5 },
  ];

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO categorization_rules
      (id, workspace, pattern, match_type, category, bucket, merchant_override, is_transfer, priority, enabled, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);

  for (const r of rules) {
    stmt.run(
      `${workspace}-rule-${r.key}`,
      workspace,
      r.pattern,
      r.matchType,
      r.category,
      r.bucket,
      r.merchantOverride,
      r.isTransfer,
      r.priority,
      SEED_NOW,
    );
  }
}

function seedBudgetCategoriesForWorkspace(
  db: DatabaseSync,
  workspace: Workspace,
  emptyLimits: boolean,
): void {
  const categories: Array<{
    key: string;
    name: string;
    bucket: TransactionBucket;
    monthlyLimit: number;
    color: string;
    sortOrder: number;
  }> = [
    { key: 'housing', name: 'Housing & Rent', bucket: 'needs', monthlyLimit: 1750, color: '#2563eb', sortOrder: 1 },
    { key: 'groceries', name: 'Groceries', bucket: 'needs', monthlyLimit: 650, color: '#10b981', sortOrder: 2 },
    { key: 'utilities', name: 'Utilities', bucket: 'needs', monthlyLimit: 260, color: '#06b6d4', sortOrder: 3 },
    { key: 'transit', name: 'Transit', bucket: 'needs', monthlyLimit: 140, color: '#0ea5e9', sortOrder: 4 },
    { key: 'healthcare', name: 'Healthcare', bucket: 'needs', monthlyLimit: 100, color: '#14b8a6', sortOrder: 5 },
    { key: 'debt', name: 'Debt Payment', bucket: 'needs', monthlyLimit: 385, color: '#6366f1', sortOrder: 6 },
    { key: 'dining', name: 'Dining & Coffee', bucket: 'wants', monthlyLimit: 320, color: '#f59e0b', sortOrder: 7 },
    { key: 'entertainment', name: 'Entertainment', bucket: 'wants', monthlyLimit: 160, color: '#ec4899', sortOrder: 8 },
    { key: 'subscriptions', name: 'Subscriptions', bucket: 'wants', monthlyLimit: 75, color: '#8b5cf6', sortOrder: 9 },
    { key: 'shopping', name: 'Shopping', bucket: 'wants', monthlyLimit: 240, color: '#f97316', sortOrder: 10 },
    { key: 'savings', name: 'Savings & Investing', bucket: 'savings', monthlyLimit: 800, color: '#22c55e', sortOrder: 11 },
  ];

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO budget_categories
      (id, workspace, name, bucket, monthly_limit, color, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const c of categories) {
    stmt.run(
      `${workspace}-cat-${c.key}`,
      workspace,
      c.name,
      c.bucket,
      emptyLimits ? 0 : c.monthlyLimit,
      c.color,
      c.sortOrder,
      SEED_NOW,
      SEED_NOW,
    );
  }
}

function seedLiveStarterDefaults(db: DatabaseSync): void {
  const existingCatCount = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM budget_categories WHERE workspace = 'live'`)
      .get() as { cnt: number }
  ).cnt;
  if (existingCatCount === 0) {
    seedBudgetCategoriesForWorkspace(db, 'live', true);
  }

  const existingRuleCount = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM categorization_rules WHERE workspace = 'live'`)
      .get() as { cnt: number }
  ).cnt;
  if (existingRuleCount === 0) {
    seedCategorizationRulesForWorkspace(db, 'live');
  }

  const existingRoomCount = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM registered_rooms WHERE workspace = 'live'`)
      .get() as { cnt: number }
  ).cnt;
  if (existingRoomCount === 0) {
    const rooms: Array<{
      type: RegisteredAccountType;
      annualLimit: number;
      notes: string;
    }> = [
      { type: 'tfsa', annualLimit: 7000, notes: '2026 CRA TFSA dollar limit ($7,000)' },
      { type: 'fhsa', annualLimit: 8000, notes: '2026 CRA FHSA annual participation limit ($8,000)' },
      { type: 'rrsp', annualLimit: 0, notes: 'Set your 2026 RRSP deduction limit from your CRA Notice of Assessment' },
    ];
    const roomStmt = db.prepare(`
      INSERT OR IGNORE INTO registered_rooms
        (id, workspace, tax_year, account_type, annual_limit, carry_forward_room, ytd_contributions, ytd_withdrawals, notes, updated_at)
      VALUES (?, 'live', 2026, ?, ?, 0, 0, 0, ?, ?)
    `);
    for (const r of rooms) {
      roomStmt.run(`live-room-2026-${r.type}`, r.type, r.annualLimit, r.notes, SEED_NOW);
    }
  }
}

function seedDemoData(db: DatabaseSync): void {
  // 1. Connections (encrypted placeholder secrets, never raw tokens)
  const connStmt = db.prepare(`
    INSERT INTO connections
      (id, workspace, provider, institution_name, institution_id, status, encrypted_credentials, cursor, last_sync_at, last_error, created_at, updated_at)
    VALUES (?, 'demo', ?, ?, ?, 'connected', ?, ?, ?, NULL, ?, ?)
  `);
  connStmt.run(
    CONN_IDS.nbc,
    'plaid',
    'National Bank of Canada',
    'ins_nbc_ca',
    encryptSecret({ demo: true, provider: 'plaid', itemId: 'demo-nbc-item' }),
    'demo-cursor-20261211',
    SEED_NOW,
    SEED_NOW,
    SEED_NOW,
  );
  connStmt.run(
    CONN_IDS.nbdb,
    'snaptrade',
    'National Bank Direct Brokerage',
    'NBDB',
    encryptSecret({ demo: true, provider: 'snaptrade', accountGroup: 'demo-nbdb' }),
    null,
    SEED_NOW,
    SEED_NOW,
    SEED_NOW,
  );

  // 2. Accounts
  const accounts: Array<{
    id: string;
    connectionId: string | null;
    institution: string;
    name: string;
    mask: string;
    accountClass: AccountClass;
    subtype: AccountSubtype;
    currency: Currency;
    balance: number;
    creditLimit: number | null;
    apr: number | null;
    minimumPayment: number | null;
  }> = [
    {
      id: ACC_IDS.chequing,
      connectionId: CONN_IDS.nbc,
      institution: 'National Bank of Canada',
      name: 'National Bank Chequing',
      mask: '4821',
      accountClass: 'banking',
      subtype: 'chequing',
      currency: 'CAD',
      balance: 8420.0,
      creditLimit: null,
      apr: null,
      minimumPayment: null,
    },
    {
      id: ACC_IDS.hisa,
      connectionId: CONN_IDS.nbc,
      institution: 'National Bank of Canada',
      name: 'National Bank HISA',
      mask: '7310',
      accountClass: 'banking',
      subtype: 'savings',
      currency: 'CAD',
      balance: 22500.0,
      creditLimit: null,
      apr: 3.75,
      minimumPayment: null,
    },
    {
      id: ACC_IDS.mastercard,
      connectionId: CONN_IDS.nbc,
      institution: 'National Bank of Canada',
      name: 'National Bank World Elite Mastercard',
      mask: '9044',
      accountClass: 'credit',
      subtype: 'credit_card',
      currency: 'CAD',
      balance: -1640.0,
      creditLimit: 12000.0,
      apr: 20.99,
      minimumPayment: 50.0,
    },
    {
      id: ACC_IDS.autoLoan,
      connectionId: null,
      institution: 'National Bank of Canada',
      name: 'Auto Loan',
      mask: '2218',
      accountClass: 'liability',
      subtype: 'loan',
      currency: 'CAD',
      balance: -11200.0,
      creditLimit: null,
      apr: 5.49,
      minimumPayment: 385.0,
    },
    {
      id: ACC_IDS.tfsa,
      connectionId: CONN_IDS.nbdb,
      institution: 'National Bank Direct Brokerage',
      name: 'NBDB TFSA',
      mask: '6101',
      accountClass: 'investment',
      subtype: 'tfsa',
      currency: 'CAD',
      balance: 1420.0,
      creditLimit: null,
      apr: null,
      minimumPayment: null,
    },
    {
      id: ACC_IDS.rrspCad,
      connectionId: CONN_IDS.nbdb,
      institution: 'National Bank Direct Brokerage',
      name: 'NBDB RRSP (CAD)',
      mask: '6102',
      accountClass: 'investment',
      subtype: 'rrsp',
      currency: 'CAD',
      balance: 890.0,
      creditLimit: null,
      apr: null,
      minimumPayment: null,
    },
    {
      id: ACC_IDS.rrspUsd,
      connectionId: CONN_IDS.nbdb,
      institution: 'National Bank Direct Brokerage',
      name: 'NBDB RRSP (USD)',
      mask: '6103',
      accountClass: 'investment',
      subtype: 'rrsp',
      currency: 'USD',
      balance: 640.0,
      creditLimit: null,
      apr: null,
      minimumPayment: null,
    },
    {
      id: ACC_IDS.fhsa,
      connectionId: CONN_IDS.nbdb,
      institution: 'National Bank Direct Brokerage',
      name: 'NBDB FHSA',
      mask: '6104',
      accountClass: 'investment',
      subtype: 'fhsa',
      currency: 'CAD',
      balance: 520.0,
      creditLimit: null,
      apr: null,
      minimumPayment: null,
    },
    {
      id: ACC_IDS.nonReg,
      connectionId: CONN_IDS.nbdb,
      institution: 'National Bank Direct Brokerage',
      name: 'NBDB Non-Registered',
      mask: '6105',
      accountClass: 'investment',
      subtype: 'non_reg',
      currency: 'USD',
      balance: 380.0,
      creditLimit: null,
      apr: null,
      minimumPayment: null,
    },
  ];

  const accStmt = db.prepare(`
    INSERT INTO accounts
      (id, workspace, connection_id, external_account_id, institution, name, mask, account_class, subtype, currency, balance, credit_limit, apr, minimum_payment, is_hidden, source, last_synced_at, created_at, updated_at)
    VALUES (?, 'demo', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'seed', ?, ?, ?)
  `);

  for (const a of accounts) {
    accStmt.run(
      a.id,
      a.connectionId,
      a.institution,
      a.name,
      a.mask,
      a.accountClass,
      a.subtype,
      a.currency,
      a.balance,
      a.creditLimit,
      a.apr,
      a.minimumPayment,
      SEED_NOW,
      SEED_NOW,
      SEED_NOW,
    );
  }

  // 3. Holdings (target weights sum to 100%)
  const holdings: Array<{
    id: string;
    accountId: string;
    symbol: string;
    name: string;
    quantity: number;
    avgCost: number;
    currency: Currency;
    assetClass: HoldingAssetClass;
    sector: string;
    geography: HoldingGeography;
    targetWeight: number;
    annualDividendPerShare: number;
  }> = [
    {
      id: 'demo-hold-xeqt',
      accountId: ACC_IDS.tfsa,
      symbol: 'XEQT.TO',
      name: 'iShares Core Equity ETF Portfolio',
      quantity: 1050,
      avgCost: 29.6,
      currency: 'CAD',
      assetClass: 'equity',
      sector: 'Broad Market ETF',
      geography: 'Global',
      targetWeight: 32,
      annualDividendPerShare: 0.68,
    },
    {
      id: 'demo-hold-na',
      accountId: ACC_IDS.tfsa,
      symbol: 'NA.TO',
      name: 'National Bank of Canada',
      quantity: 85,
      avgCost: 108.4,
      currency: 'CAD',
      assetClass: 'equity',
      sector: 'Financials',
      geography: 'Canada',
      targetWeight: 10,
      annualDividendPerShare: 4.56,
    },
    {
      id: 'demo-hold-vdy',
      accountId: ACC_IDS.rrspCad,
      symbol: 'VDY.TO',
      name: 'Vanguard FTSE Canadian High Dividend Yield ETF',
      quantity: 340,
      avgCost: 44.1,
      currency: 'CAD',
      assetClass: 'equity',
      sector: 'Canadian Dividend',
      geography: 'Canada',
      targetWeight: 14,
      annualDividendPerShare: 2.28,
    },
    {
      id: 'demo-hold-msft',
      accountId: ACC_IDS.rrspUsd,
      symbol: 'MSFT',
      name: 'Microsoft Corporation',
      quantity: 32,
      avgCost: 378.0,
      currency: 'USD',
      assetClass: 'equity',
      sector: 'Technology',
      geography: 'US',
      targetWeight: 15,
      annualDividendPerShare: 3.32,
    },
    {
      id: 'demo-hold-cash',
      accountId: ACC_IDS.fhsa,
      symbol: 'CASH.TO',
      name: 'Global X High Interest Savings ETF',
      quantity: 240,
      avgCost: 50.01,
      currency: 'CAD',
      assetClass: 'cash_equiv',
      sector: 'High Interest Cash',
      geography: 'Canada',
      targetWeight: 10,
      annualDividendPerShare: 2.1,
    },
    {
      id: 'demo-hold-vfv',
      accountId: ACC_IDS.fhsa,
      symbol: 'VFV.TO',
      name: 'Vanguard S&P 500 Index ETF',
      quantity: 70,
      avgCost: 121.0,
      currency: 'CAD',
      assetClass: 'equity',
      sector: 'US Equity ETF',
      geography: 'US',
      targetWeight: 9,
      annualDividendPerShare: 1.68,
    },
    {
      id: 'demo-hold-aapl',
      accountId: ACC_IDS.nonReg,
      symbol: 'AAPL',
      name: 'Apple Inc.',
      quantity: 36,
      avgCost: 196.5,
      currency: 'USD',
      assetClass: 'equity',
      sector: 'Technology',
      geography: 'US',
      targetWeight: 10,
      annualDividendPerShare: 1.0,
    },
  ];

  const holdStmt = db.prepare(`
    INSERT INTO holdings
      (id, workspace, account_id, symbol, name, quantity, avg_cost, currency, asset_class, sector, geography, target_weight, annual_dividend_per_share, source, created_at, updated_at)
    VALUES (?, 'demo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?, ?)
  `);

  for (const h of holdings) {
    holdStmt.run(
      h.id,
      h.accountId,
      h.symbol,
      h.name,
      h.quantity,
      h.avgCost,
      h.currency,
      h.assetClass,
      h.sector,
      h.geography,
      h.targetWeight,
      h.annualDividendPerShare,
      SEED_NOW,
      SEED_NOW,
    );
  }

  // 4. Portfolio Snapshots (aligned with exact Dec 11, 2026 portfolio total of $122,715.58 CAD)
  const END_PORTFOLIO_VALUE_CAD = 122715.58;
  const END_CASH_CAD = 4242.7;
  const END_CONTRIBUTIONS_CAD = 104200.0;
  const START_PORTFOLIO_VALUE_CAD = 88400.0;
  const START_CONTRIBUTIONS_CAD = 85600.0;

  const snapshotDates = generateTimelineDates('2025-09-15', '2026-12-11');
  const snapStmt = db.prepare(`
    INSERT INTO portfolio_snapshots
      (id, workspace, date, total_value_cad, contributions_cad, cash_cad, fx_rate)
    VALUES (?, 'demo', ?, ?, ?, ?, ?)
  `);

  const snapSteps = snapshotDates.length - 1;
  for (let i = 0; i < snapshotDates.length; i += 1) {
    const t = snapSteps > 0 ? i / snapSteps : 1;
    const contrib =
      i === snapSteps
        ? END_CONTRIBUTIONS_CAD
        : round2(START_CONTRIBUTIONS_CAD + Math.floor(t * 15) * ((END_CONTRIBUTIONS_CAD - START_CONTRIBUTIONS_CAD) / 15));
    const marketWave = Math.sin(i * 0.39) * 1450 + Math.cos(i * 0.18) * 950;
    const totalVal =
      i === snapSteps
        ? END_PORTFOLIO_VALUE_CAD
        : round2(
            START_PORTFOLIO_VALUE_CAD +
              t * (END_PORTFOLIO_VALUE_CAD - START_PORTFOLIO_VALUE_CAD) +
              marketWave * (1 - t * 0.45),
          );
    const cashVal = i === snapSteps ? END_CASH_CAD : round2(3100 + Math.sin(i * 0.6) * 850);
    snapStmt.run(`demo-snap-${snapshotDates[i]}`, snapshotDates[i], totalVal, contrib, cashVal, FX_USDCAD);
  }

  // 5. Investment Activities (12+ months of deposits, buys, dividends)
  const actStmt = db.prepare(`
    INSERT INTO investment_activities
      (id, workspace, account_id, date, type, symbol, description, quantity, price, amount, currency, fees, external_activity_id, source, created_at)
    VALUES (?, 'demo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'seed', ?)
  `);

  const months2026 = [
    '2025-12',
    '2026-01',
    '2026-02',
    '2026-03',
    '2026-04',
    '2026-05',
    '2026-06',
    '2026-07',
    '2026-08',
    '2026-09',
    '2026-10',
    '2026-11',
    '2026-12',
  ];

  let actCounter = 1;
  for (let idx = 0; idx < months2026.length; idx += 1) {
    const ym = months2026[idx];
    const isCurrentDec = ym === '2026-12';

    // Monthly TFSA deposit + XEQT.TO buy
    actStmt.run(
      `demo-act-${actCounter++}`,
      ACC_IDS.tfsa,
      `${ym}-05`,
      'deposit',
      null,
      'Transfer from NBC Chequing to NBDB TFSA',
      null,
      null,
      450.0,
      'CAD',
      0,
      SEED_NOW,
    );
    const xeqtPrice = round2(30.4 + idx * 0.34);
    const xeqtQty = 13;
    actStmt.run(
      `demo-act-${actCounter++}`,
      ACC_IDS.tfsa,
      `${ym}-06`,
      'buy',
      'XEQT.TO',
      `Buy ${xeqtQty} XEQT.TO @ $${xeqtPrice.toFixed(2)}`,
      xeqtQty,
      xeqtPrice,
      round2(-(xeqtQty * xeqtPrice)),
      'CAD',
      0,
      SEED_NOW,
    );

    // Monthly FHSA deposit + CASH.TO/VFV.TO buy (Dec happens on Dec 10 so visible before Dec 11)
    const fhsaDay = isCurrentDec ? '10' : '20';
    actStmt.run(
      `demo-act-${actCounter++}`,
      ACC_IDS.fhsa,
      `${ym}-${fhsaDay}`,
      'deposit',
      null,
      'Transfer from NBC Chequing to NBDB FHSA',
      null,
      null,
      350.0,
      'CAD',
      0,
      SEED_NOW,
    );

    if (idx % 2 === 0) {
      const cashQty = 7;
      actStmt.run(
        `demo-act-${actCounter++}`,
        ACC_IDS.fhsa,
        `${ym}-${isCurrentDec ? '11' : '21'}`,
        'buy',
        'CASH.TO',
        `Buy ${cashQty} CASH.TO @ $50.02`,
        cashQty,
        50.02,
        round2(-(cashQty * 50.02)),
        'CAD',
        0,
        SEED_NOW,
      );
    } else {
      const vfvPrice = round2(126.5 + idx * 1.45);
      actStmt.run(
        `demo-act-${actCounter++}`,
        ACC_IDS.fhsa,
        `${ym}-21`,
        'buy',
        'VFV.TO',
        `Buy 2 VFV.TO @ $${vfvPrice.toFixed(2)}`,
        2,
        vfvPrice,
        round2(-(2 * vfvPrice)),
        'CAD',
        0,
        SEED_NOW,
      );
    }

    // Monthly VDY.TO & CASH.TO dividends
    actStmt.run(
      `demo-act-${actCounter++}`,
      ACC_IDS.rrspCad,
      `${ym}-08`,
      'dividend',
      'VDY.TO',
      'VDY.TO Monthly Dividend Distribution',
      null,
      null,
      64.6,
      'CAD',
      0,
      SEED_NOW,
    );
    actStmt.run(
      `demo-act-${actCounter++}`,
      ACC_IDS.fhsa,
      `${ym}-07`,
      'dividend',
      'CASH.TO',
      'CASH.TO Monthly Distribution',
      null,
      null,
      42.0,
      'CAD',
      0,
      SEED_NOW,
    );

    // Quarterly dividends (Dec, Mar, Jun, Sep)
    if (['12', '03', '06', '09'].includes(ym.slice(5))) {
      const divDay = isCurrentDec ? '09' : '27';
      actStmt.run(
        `demo-act-${actCounter++}`,
        ACC_IDS.tfsa,
        `${ym}-${divDay}`,
        'dividend',
        'XEQT.TO',
        'XEQT.TO Quarterly Distribution',
        null,
        null,
        178.5,
        'CAD',
        0,
        SEED_NOW,
      );
      actStmt.run(
        `demo-act-${actCounter++}`,
        ACC_IDS.tfsa,
        `${ym}-${divDay}`,
        'dividend',
        'NA.TO',
        'National Bank of Canada Quarterly Dividend',
        null,
        null,
        96.9,
        'CAD',
        0,
        SEED_NOW,
      );
      actStmt.run(
        `demo-act-${actCounter++}`,
        ACC_IDS.rrspUsd,
        `${ym}-${divDay}`,
        'dividend',
        'MSFT',
        'Microsoft Corp Quarterly Dividend',
        null,
        null,
        26.56,
        'USD',
        0,
        SEED_NOW,
      );
    }
  }

  // Extra NBDB US buys
  const extraBuys: Array<{
    accountId: string;
    date: string;
    type: InvestmentActivityType;
    symbol: string;
    qty: number;
    price: number;
    currency: Currency;
  }> = [
    { accountId: ACC_IDS.rrspUsd, date: '2026-02-14', type: 'buy', symbol: 'MSFT', qty: 4, price: 402.5, currency: 'USD' },
    { accountId: ACC_IDS.nonReg, date: '2026-04-18', type: 'buy', symbol: 'AAPL', qty: 6, price: 212.0, currency: 'USD' },
    { accountId: ACC_IDS.tfsa, date: '2026-08-12', type: 'buy', symbol: 'NA.TO', qty: 10, price: 126.4, currency: 'CAD' },
    { accountId: ACC_IDS.rrspCad, date: '2026-10-15', type: 'buy', symbol: 'VDY.TO', qty: 25, price: 47.8, currency: 'CAD' },
  ];
  for (const b of extraBuys) {
    actStmt.run(
      `demo-act-${actCounter++}`,
      b.accountId,
      b.date,
      b.type,
      b.symbol,
      `Buy ${b.qty} ${b.symbol} @ $${b.price.toFixed(2)}`,
      b.qty,
      b.price,
      round2(-(b.qty * b.price)),
      b.currency,
      0,
      SEED_NOW,
    );
  }

  // 6. Salary Profile (Quebec Bi-Weekly)
  const deductions: SalaryDeduction[] = [
    { id: 'ded-fed-tax', label: 'Federal Income Tax', amount: 412.5, kind: 'tax' },
    { id: 'ded-qc-tax', label: 'Quebec Provincial Tax', amount: 478.2, kind: 'tax' },
    { id: 'ded-qpp', label: 'QPP (RRQ)', amount: 196.4, kind: 'statutory' },
    { id: 'ded-ei', label: 'EI (Assurance-emploi)', amount: 45.2, kind: 'statutory' },
    { id: 'ded-qpip', label: 'QPIP (RQAP)', amount: 17.04, kind: 'statutory' },
    { id: 'ded-health', label: 'Group Health & Dental', amount: 42.5, kind: 'benefit' },
    {
      id: 'ded-rrsp-match',
      label: 'Employer RRSP Match (4%)',
      amount: 138.0,
      kind: 'retirement_match',
      isEmployerMatch: true,
    },
  ];
  const payFrequency: PayFrequency = 'biweekly';
  db.prepare(`
    INSERT INTO salary_profiles
      (id, workspace, name, pay_frequency, gross_per_pay, net_per_pay, deductions_json, employer_match_per_pay, province, updated_at)
    VALUES (?, 'demo', ?, ?, ?, ?, ?, ?, 'QC', ?)
  `).run(
    'demo-salary-qc',
    'Quebec Bi-Weekly Salary',
    payFrequency,
    3450.0,
    2258.16,
    JSON.stringify(deductions),
    138.0,
    SEED_NOW,
  );

  // 7. Budget Categories & Categorization Rules
  seedBudgetCategoriesForWorkspace(db, 'demo', false);
  seedCategorizationRulesForWorkspace(db, 'demo');

  // 8. 12+ months of realistic Canadian/Quebec transactions up to 2026-12-11
  const txStmt = db.prepare(`
    INSERT INTO transactions
      (id, workspace, account_id, external_tx_id, date, description, merchant, amount, currency, amount_cad, category, bucket, is_transfer, transfer_pair_id, is_recurring, pending, notes, source, import_batch_id, created_at, updated_at, display_merchant, review_state)
    VALUES (?, 'demo', ?, NULL, ?, ?, ?, ?, 'CAD', ?, ?, ?, ?, ?, ?, 0, NULL, 'seed', NULL, ?, ?, ?, 'done')
  `);

  let txSeq = 1;
  const insertTx = (params: {
    id?: string;
    accountId: string;
    date: string;
    description: string;
    merchant: string;
    amount: number;
    category: string;
    bucket: TransactionBucket;
    isTransfer?: number;
    transferPairId?: string | null;
    isRecurring?: number;
  }): string => {
    const id = params.id ?? `demo-tx-${txSeq++}`;
    txStmt.run(
      id,
      params.accountId,
      params.date,
      params.description,
      params.merchant,
      params.amount,
      params.amount,
      params.category,
      params.bucket,
      params.isTransfer ?? 0,
      params.transferPairId ?? null,
      params.isRecurring ?? 0,
      SEED_NOW,
      SEED_NOW,
      cleanMerchantName(params.merchant),
    );
    return id;
  };

  // Bi-weekly payroll deposits from 2025-12-05 through 2026-12-04 (27 paycheques)
  let payDate = '2025-12-05';
  while (payDate <= '2026-12-11') {
    insertTx({
      accountId: ACC_IDS.chequing,
      date: payDate,
      description: 'PAIE EMPLOYEUR TECH MONTREAL INC',
      merchant: 'Employeur Tech Montréal',
      amount: 2258.16,
      category: 'Payroll',
      bucket: 'income',
      isRecurring: 1,
    });
    payDate = addDays(payDate, 14);
  }

  for (let mIdx = 0; mIdx < months2026.length; mIdx += 1) {
    const ym = months2026[mIdx];
    const isDec2026 = ym === '2026-12';
    const seasonWinter = ['12', '01', '02', '03'].includes(ym.slice(5));

    // Fixed monthly needs (1st..15th)
    insertTx({
      accountId: ACC_IDS.chequing,
      date: `${ym}-01`,
      description: 'LOYER PLATEAU MONT-ROYAL',
      merchant: 'Plateau Mont-Royal Rent',
      amount: -1750.0,
      category: 'Housing & Rent',
      bucket: 'needs',
      isRecurring: 1,
    });

    insertTx({
      accountId: ACC_IDS.chequing,
      date: `${ym}-02`,
      description: 'STM OPUS RECHARGEMENT MENSUEL',
      merchant: 'STM Opus',
      amount: -100.0,
      category: 'Transit',
      bucket: 'needs',
      isRecurring: 1,
    });

    insertTx({
      accountId: ACC_IDS.chequing,
      date: `${ym}-04`,
      description: 'HYDRO-QUEBEC FACTURE PRELEVEMENT',
      merchant: 'Hydro-Québec',
      amount: seasonWinter ? -144.2 : -82.6,
      category: 'Utilities',
      bucket: 'needs',
      isRecurring: 1,
    });

    insertTx({
      accountId: ACC_IDS.mastercard,
      date: `${ym}-06`,
      description: 'BELL CANADA MOBILITE ET FIBRE',
      merchant: 'Bell Canada',
      amount: -118.45,
      category: 'Utilities',
      bucket: 'needs',
      isRecurring: 1,
    });

    insertTx({
      accountId: ACC_IDS.mastercard,
      date: `${ym}-08`,
      description: 'SPOTIFY CANADA INC',
      merchant: 'Spotify Canada',
      amount: -12.64,
      category: 'Subscriptions',
      bucket: 'wants',
      isRecurring: 1,
    });

    // Groceries & coffee in first 11 days
    insertTx({
      accountId: ACC_IDS.mastercard,
      date: `${ym}-03`,
      description: 'IGA EXTRA MARCHE RACHEL',
      merchant: 'IGA',
      amount: round2(-(108.4 + (mIdx % 4) * 11.2)),
      category: 'Groceries',
      bucket: 'needs',
    });

    insertTx({
      accountId: ACC_IDS.mastercard,
      date: `${ym}-05`,
      description: 'TIM HORTONS #1428 MONTREAL',
      merchant: 'Tim Hortons',
      amount: round2(-(8.45 + (mIdx % 3) * 2.15)),
      category: 'Dining & Coffee',
      bucket: 'wants',
    });

    insertTx({
      accountId: ACC_IDS.mastercard,
      date: `${ym}-07`,
      description: 'COSTCO WHOLESALE #542 ANJOU',
      merchant: 'Costco',
      amount: round2(-(176.8 + (mIdx % 3) * 19.5)),
      category: 'Groceries',
      bucket: 'needs',
    });

    insertTx({
      accountId: ACC_IDS.mastercard,
      date: `${ym}-09`,
      description: 'BISTRO ST-LAURENT MONTREAL',
      merchant: 'Bistro St-Laurent',
      amount: round2(-(68.5 + (mIdx % 4) * 9.25)),
      category: 'Dining & Coffee',
      bucket: 'wants',
    });

    insertTx({
      accountId: ACC_IDS.mastercard,
      date: `${ym}-10`,
      description: 'SAQ SELECTION #23104',
      merchant: 'SAQ',
      amount: round2(-(38.9 + (mIdx % 3) * 8.5)),
      category: 'Entertainment',
      bucket: 'wants',
    });

    // Paired transfer: NBC Chequing -> NBDB TFSA on 5th
    const tfsaOutId = `demo-tx-trf-tfsa-out-${ym}`;
    const tfsaInId = `demo-tx-trf-tfsa-in-${ym}`;
    insertTx({
      id: tfsaOutId,
      accountId: ACC_IDS.chequing,
      date: `${ym}-05`,
      description: 'VIREMENT NBDB TFSA COTISATION',
      merchant: 'NBDB TFSA Transfer',
      amount: -450.0,
      category: 'Investment Transfer',
      bucket: 'transfer',
      isTransfer: 1,
      transferPairId: tfsaInId,
      isRecurring: 1,
    });
    insertTx({
      id: tfsaInId,
      accountId: ACC_IDS.tfsa,
      date: `${ym}-05`,
      description: 'DEPOT NBDB TFSA DEPUIS CHEQUES NBC',
      merchant: 'NBDB TFSA Transfer',
      amount: 450.0,
      category: 'Investment Transfer',
      bucket: 'transfer',
      isTransfer: 1,
      transferPairId: tfsaOutId,
      isRecurring: 1,
    });

    // Paired transfer: NBC Chequing -> NBDB FHSA (10th in Dec 2026 so <= Dec 11, 20th otherwise)
    const fhsaDay = isDec2026 ? '10' : '20';
    const fhsaOutId = `demo-tx-trf-fhsa-out-${ym}`;
    const fhsaInId = `demo-tx-trf-fhsa-in-${ym}`;
    insertTx({
      id: fhsaOutId,
      accountId: ACC_IDS.chequing,
      date: `${ym}-${fhsaDay}`,
      description: 'VIREMENT NBDB FHSA COTISATION',
      merchant: 'NBDB FHSA Transfer',
      amount: -350.0,
      category: 'Investment Transfer',
      bucket: 'transfer',
      isTransfer: 1,
      transferPairId: fhsaInId,
      isRecurring: 1,
    });
    insertTx({
      id: fhsaInId,
      accountId: ACC_IDS.fhsa,
      date: `${ym}-${fhsaDay}`,
      description: 'DEPOT NBDB FHSA DEPUIS CHEQUES NBC',
      merchant: 'NBDB FHSA Transfer',
      amount: 350.0,
      category: 'Investment Transfer',
      bucket: 'transfer',
      isTransfer: 1,
      transferPairId: fhsaOutId,
      isRecurring: 1,
    });

    // Remaining month expenses only for months before Dec 11, 2026
    if (!isDec2026) {
      insertTx({
        accountId: ACC_IDS.mastercard,
        date: `${ym}-12`,
        description: 'TIM HORTONS #1428 MONTREAL',
        merchant: 'Tim Hortons',
        amount: -11.2,
        category: 'Dining & Coffee',
        bucket: 'wants',
      });
      insertTx({
        accountId: ACC_IDS.mastercard,
        date: `${ym}-14`,
        description: 'IGA EXTRA MARCHE RACHEL',
        merchant: 'IGA',
        amount: round2(-(118.9 + (mIdx % 3) * 14.1)),
        category: 'Groceries',
        bucket: 'needs',
      });
      insertTx({
        accountId: ACC_IDS.chequing,
        date: `${ym}-15`,
        description: 'PRELEVEMENT AUTO LOAN NBC',
        merchant: 'NBC Auto Loan',
        amount: -385.0,
        category: 'Debt Payment',
        bucket: 'needs',
        isRecurring: 1,
      });
      insertTx({
        accountId: ACC_IDS.mastercard,
        date: `${ym}-16`,
        description: 'NETFLIX.COM CANADA',
        merchant: 'Netflix Canada',
        amount: -18.99,
        category: 'Subscriptions',
        bucket: 'wants',
        isRecurring: 1,
      });
      insertTx({
        accountId: ACC_IDS.mastercard,
        date: `${ym}-18`,
        description: 'PHARMAPRIX #0042 ST-DENIS',
        merchant: 'Pharmaprix',
        amount: round2(-(34.5 + (mIdx % 4) * 6.2)),
        category: 'Healthcare',
        bucket: 'needs',
      });
      insertTx({
        accountId: ACC_IDS.mastercard,
        date: `${ym}-21`,
        description: 'COSTCO WHOLESALE #542 ANJOU',
        merchant: 'Costco',
        amount: round2(-(154.2 + (mIdx % 4) * 16.4)),
        category: 'Groceries',
        bucket: 'needs',
      });
      insertTx({
        accountId: ACC_IDS.mastercard,
        date: `${ym}-23`,
        description: 'LA MAISON SIMONS CENTRE-VILLE',
        merchant: 'Simons',
        amount: round2(-(94.0 + (mIdx % 3) * 32.5)),
        category: 'Shopping',
        bucket: 'wants',
      });
      insertTx({
        accountId: ACC_IDS.mastercard,
        date: `${ym}-25`,
        description: 'BISTRO ST-LAURENT MONTREAL',
        merchant: 'Bistro St-Laurent',
        amount: round2(-(82.4 + (mIdx % 3) * 11.0)),
        category: 'Dining & Coffee',
        bucket: 'wants',
      });
      insertTx({
        accountId: ACC_IDS.mastercard,
        date: `${ym}-27`,
        description: 'IGA EXTRA MARCHE RACHEL',
        merchant: 'IGA',
        amount: round2(-(96.3 + (mIdx % 3) * 8.4)),
        category: 'Groceries',
        bucket: 'needs',
      });

      // Paired Mastercard payment on 22nd
      const ccOutId = `demo-tx-trf-cc-out-${ym}`;
      const ccInId = `demo-tx-trf-cc-in-${ym}`;
      insertTx({
        id: ccOutId,
        accountId: ACC_IDS.chequing,
        date: `${ym}-22`,
        description: 'PAIEMENT MASTERCARD WORLD ELITE NBC',
        merchant: 'NBC Mastercard Payment',
        amount: -950.0,
        category: 'Credit Card Payment',
        bucket: 'transfer',
        isTransfer: 1,
        transferPairId: ccInId,
        isRecurring: 1,
      });
      insertTx({
        id: ccInId,
        accountId: ACC_IDS.mastercard,
        date: `${ym}-22`,
        description: 'PAIEMENT RECU MERCIDEPOT NBC',
        merchant: 'NBC Mastercard Payment',
        amount: 950.0,
        category: 'Credit Card Payment',
        bucket: 'transfer',
        isTransfer: 1,
        transferPairId: ccOutId,
        isRecurring: 1,
      });
    } else {
      // Dec 11 additional purchase today
      insertTx({
        accountId: ACC_IDS.mastercard,
        date: '2026-12-11',
        description: 'CANADIAN TIRE #0114 MONTREAL',
        merchant: 'Canadian Tire',
        amount: -64.38,
        category: 'Shopping',
        bucket: 'wants',
      });
    }
  }

  // 9. Recurring Items
  const recurringItems: Array<{
    id: string;
    name: string;
    merchant: string;
    amount: number;
    isIncome: number;
    cadence: RecurringCadence;
    category: string;
    bucket: TransactionBucket;
    nextDueDate: string;
    lastSeenDate: string;
    accountId: string;
  }> = [
    {
      id: 'demo-rec-payroll',
      name: 'Quebec Bi-Weekly Paycheque',
      merchant: 'Employeur Tech Montréal',
      amount: 2258.16,
      isIncome: 1,
      cadence: 'biweekly',
      category: 'Payroll',
      bucket: 'income',
      nextDueDate: '2026-12-18',
      lastSeenDate: '2026-12-04',
      accountId: ACC_IDS.chequing,
    },
    {
      id: 'demo-rec-rent',
      name: 'Plateau Mont-Royal Rent',
      merchant: 'Plateau Mont-Royal Rent',
      amount: 1750.0,
      isIncome: 0,
      cadence: 'monthly',
      category: 'Housing & Rent',
      bucket: 'needs',
      nextDueDate: '2027-01-01',
      lastSeenDate: '2026-12-01',
      accountId: ACC_IDS.chequing,
    },
    {
      id: 'demo-rec-auto',
      name: 'Auto Loan Payment',
      merchant: 'NBC Auto Loan',
      amount: 385.0,
      isIncome: 0,
      cadence: 'monthly',
      category: 'Debt Payment',
      bucket: 'needs',
      nextDueDate: '2026-12-15',
      lastSeenDate: '2026-11-15',
      accountId: ACC_IDS.chequing,
    },
    {
      id: 'demo-rec-hydro',
      name: 'Hydro-Québec',
      merchant: 'Hydro-Québec',
      amount: 144.2,
      isIncome: 0,
      cadence: 'monthly',
      category: 'Utilities',
      bucket: 'needs',
      nextDueDate: '2027-01-04',
      lastSeenDate: '2026-12-04',
      accountId: ACC_IDS.chequing,
    },
    {
      id: 'demo-rec-bell',
      name: 'Bell Canada Internet & Mobile',
      merchant: 'Bell Canada',
      amount: 118.45,
      isIncome: 0,
      cadence: 'monthly',
      category: 'Utilities',
      bucket: 'needs',
      nextDueDate: '2027-01-06',
      lastSeenDate: '2026-12-06',
      accountId: ACC_IDS.mastercard,
    },
    {
      id: 'demo-rec-stm',
      name: 'STM Opus Monthly Pass',
      merchant: 'STM Opus',
      amount: 100.0,
      isIncome: 0,
      cadence: 'monthly',
      category: 'Transit',
      bucket: 'needs',
      nextDueDate: '2027-01-02',
      lastSeenDate: '2026-12-02',
      accountId: ACC_IDS.chequing,
    },
    {
      id: 'demo-rec-netflix',
      name: 'Netflix Canada',
      merchant: 'Netflix Canada',
      amount: 18.99,
      isIncome: 0,
      cadence: 'monthly',
      category: 'Subscriptions',
      bucket: 'wants',
      nextDueDate: '2026-12-16',
      lastSeenDate: '2026-11-16',
      accountId: ACC_IDS.mastercard,
    },
    {
      id: 'demo-rec-spotify',
      name: 'Spotify Canada',
      merchant: 'Spotify Canada',
      amount: 12.64,
      isIncome: 0,
      cadence: 'monthly',
      category: 'Subscriptions',
      bucket: 'wants',
      nextDueDate: '2027-01-08',
      lastSeenDate: '2026-12-08',
      accountId: ACC_IDS.mastercard,
    },
  ];

  const recStmt = db.prepare(`
    INSERT INTO recurring_items
      (id, workspace, name, merchant, amount, is_income, cadence, category, bucket, next_due_date, last_seen_date, account_id, active, auto_detected, created_at, updated_at)
    VALUES (?, 'demo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
  `);
  for (const r of recurringItems) {
    recStmt.run(
      r.id,
      r.name,
      r.merchant,
      r.amount,
      r.isIncome,
      r.cadence,
      r.category,
      r.bucket,
      r.nextDueDate,
      r.lastSeenDate,
      r.accountId,
      SEED_NOW,
      SEED_NOW,
    );
  }

  // 10. Savings Goals
  const goals = [
    {
      id: 'demo-goal-emergency',
      name: 'Emergency Fund',
      targetAmount: 24000,
      currentAmount: 22500,
      monthlyContribution: 250,
      targetDate: '2027-06-01',
      linkedAccountId: ACC_IDS.hisa,
      priority: 1,
    },
    {
      id: 'demo-goal-japan',
      name: 'Japan Trip 2027',
      targetAmount: 6500,
      currentAmount: 3100,
      monthlyContribution: 300,
      targetDate: '2027-10-15',
      linkedAccountId: ACC_IDS.chequing,
      priority: 2,
    },
    {
      id: 'demo-goal-downpayment',
      name: 'Down Payment Boost',
      targetAmount: 40000,
      currentAmount: 22623.6,
      monthlyContribution: 650,
      targetDate: '2029-05-01',
      linkedAccountId: ACC_IDS.fhsa,
      priority: 3,
    },
  ];

  const goalStmt = db.prepare(`
    INSERT INTO savings_goals
      (id, workspace, name, target_amount, current_amount, monthly_contribution, target_date, linked_account_id, priority, created_at, updated_at)
    VALUES (?, 'demo', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const g of goals) {
    goalStmt.run(
      g.id,
      g.name,
      g.targetAmount,
      g.currentAmount,
      g.monthlyContribution,
      g.targetDate,
      g.linkedAccountId,
      g.priority,
      SEED_NOW,
      SEED_NOW,
    );
  }

  // 11. Registered Rooms (2026)
  const rooms: Array<{
    type: RegisteredAccountType;
    annualLimit: number;
    carryForwardRoom: number;
    ytdContributions: number;
    ytdWithdrawals: number;
    notes: string;
  }> = [
    {
      type: 'tfsa',
      annualLimit: 7000,
      carryForwardRoom: 12500,
      ytdContributions: 5400,
      ytdWithdrawals: 0,
      notes: '12 monthly NBDB TFSA contributions of $450 in 2026',
    },
    {
      type: 'rrsp',
      annualLimit: 16146,
      carryForwardRoom: 8400,
      ytdContributions: 6800,
      ytdWithdrawals: 0,
      notes: '18% of $89,700 prior-year earned income plus carry-forward room',
    },
    {
      type: 'fhsa',
      annualLimit: 8000,
      carryForwardRoom: 4000,
      ytdContributions: 4200,
      ytdWithdrawals: 0,
      notes: '12 monthly NBDB FHSA contributions of $350 in 2026',
    },
  ];

  const roomStmt = db.prepare(`
    INSERT INTO registered_rooms
      (id, workspace, tax_year, account_type, annual_limit, carry_forward_room, ytd_contributions, ytd_withdrawals, notes, updated_at)
    VALUES (?, 'demo', 2026, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rooms) {
    roomStmt.run(
      `demo-room-2026-${r.type}`,
      r.type,
      r.annualLimit,
      r.carryForwardRoom,
      r.ytdContributions,
      r.ytdWithdrawals,
      r.notes,
      SEED_NOW,
    );
  }

  // 12. Planning Scenarios (3 default Canadian planning scenarios)
  const scenarios = [
    {
      id: 'demo-scen-current',
      name: 'Current Path',
      description: 'Baseline projection using current Quebec net cash flow, $800/mo registered contributions, and minimum debt service.',
      monthlyIncome: 4893,
      monthlyExpenses: 3450,
      monthlyContribution: 800,
      currentNetWorth: 140795.58,
      currentInvested: 122715.58,
      currentDebt: 12840,
      debtApr: 7.47,
      monthlyDebtPayment: 435,
      expectedReturnPct: 7.0,
      inflationPct: 2.1,
      horizonYears: 20,
      extraMonthlySavings: 0,
      extraDebtPayment: 0,
      tfsaAnnualContribution: 5400,
      rrspAnnualContribution: 6800,
      fhsaAnnualContribution: 4200,
      retirementAge: 60,
      currentAge: 31,
    },
    {
      id: 'demo-scen-tfsa-max',
      name: 'Trim $250/mo + Max TFSA',
      description: 'Redirect $250/mo from discretionary spending to max the $7,000 TFSA annual limit and compound tax-free.',
      monthlyIncome: 4893,
      monthlyExpenses: 3200,
      monthlyContribution: 1050,
      currentNetWorth: 140795.58,
      currentInvested: 122715.58,
      currentDebt: 12840,
      debtApr: 7.47,
      monthlyDebtPayment: 435,
      expectedReturnPct: 7.2,
      inflationPct: 2.1,
      horizonYears: 20,
      extraMonthlySavings: 250,
      extraDebtPayment: 0,
      tfsaAnnualContribution: 7000,
      rrspAnnualContribution: 6800,
      fhsaAnnualContribution: 4200,
      retirementAge: 58,
      currentAge: 31,
    },
    {
      id: 'demo-scen-debt-vs-invest',
      name: 'Pay Loan Faster vs Invest',
      description: 'Clear World Elite Mastercard and accelerate Auto Loan with +$300/mo before shifting payment to NBDB TFSA.',
      monthlyIncome: 4893,
      monthlyExpenses: 3450,
      monthlyContribution: 800,
      currentNetWorth: 140795.58,
      currentInvested: 122715.58,
      currentDebt: 12840,
      debtApr: 7.47,
      monthlyDebtPayment: 735,
      expectedReturnPct: 7.0,
      inflationPct: 2.1,
      horizonYears: 20,
      extraMonthlySavings: 0,
      extraDebtPayment: 300,
      tfsaAnnualContribution: 5400,
      rrspAnnualContribution: 6800,
      fhsaAnnualContribution: 4200,
      retirementAge: 60,
      currentAge: 31,
    },
  ];

  const scenStmt = db.prepare(`
    INSERT INTO planning_scenarios
      (id, workspace, name, description, monthly_income, monthly_expenses, monthly_contribution, current_net_worth, current_invested, current_debt, debt_apr, monthly_debt_payment, expected_return_pct, inflation_pct, horizon_years, extra_monthly_savings, extra_debt_payment, tfsa_annual_contribution, rrsp_annual_contribution, fhsa_annual_contribution, retirement_age, current_age, created_at, updated_at)
    VALUES (?, 'demo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const s of scenarios) {
    scenStmt.run(
      s.id,
      s.name,
      s.description,
      s.monthlyIncome,
      s.monthlyExpenses,
      s.monthlyContribution,
      s.currentNetWorth,
      s.currentInvested,
      s.currentDebt,
      s.debtApr,
      s.monthlyDebtPayment,
      s.expectedReturnPct,
      s.inflationPct,
      s.horizonYears,
      s.extraMonthlySavings,
      s.extraDebtPayment,
      s.tfsaAnnualContribution,
      s.rrspAnnualContribution,
      s.fhsaAnnualContribution,
      s.retirementAge,
      s.currentAge,
      SEED_NOW,
      SEED_NOW,
    );
  }
}

export function ensureSeeded(db: DatabaseSync): void {
  initSchema(db);

  runInTransaction(db, () => {
    upsertSettingIfMissing(db, 'active_workspace', 'demo');
    upsertSettingIfMissing(db, 'theme', 'light');
    upsertSettingIfMissing(db, 'privacy_blur', '0');
    upsertSettingIfMissing(db, 'fx_override', 'null');
    upsertSettingIfMissing(db, 'seed_version', '1');

    seedMarketQuotesAndBenchmarks(db);

    const demoCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM accounts WHERE workspace = 'demo'`).get() as {
        cnt: number;
      }
    ).cnt;
    if (demoCount === 0) {
      seedDemoData(db);
    }

    seedLiveStarterDefaults(db);
  });
}

export function resetDemoWorkspace(db: DatabaseSync): void {
  initSchema(db);

  runInTransaction(db, () => {
    const tablesInDeleteOrder = [
      'transactions',
      'holdings',
      'investment_activities',
      'portfolio_snapshots',
      'recurring_items',
      'savings_goals',
      'budget_categories',
      'categorization_rules',
      'salary_profiles',
      'registered_rooms',
      'planning_scenarios',
      'accounts',
      'connections',
    ];

    for (const table of tablesInDeleteOrder) {
      db.prepare(`DELETE FROM ${table} WHERE workspace = 'demo'`).run();
    }

    seedMarketQuotesAndBenchmarks(db);
    seedDemoData(db);
    seedLiveStarterDefaults(db);
  });
}
