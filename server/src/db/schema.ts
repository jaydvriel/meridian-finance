import type { DatabaseSync } from 'node:sqlite';
import { cleanMerchantName } from '@shared/analytics/merchantCleaner';

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS households (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      invite_code TEXT NOT NULL UNIQUE,
      created_by_user_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_households_invite_code_upper ON households(UPPER(invite_code));

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      recovery_phone TEXT,
      recovery_email TEXT,
      is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
      active_workspace TEXT NOT NULL DEFAULT 'live' CHECK (active_workspace IN ('demo', 'live')),
      theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
      privacy_blur INTEGER NOT NULL DEFAULT 0 CHECK (privacy_blur IN (0, 1)),
      fx_override REAL,
      household_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (household_opt_in IN (0, 1)),
      household_id TEXT REFERENCES households(id) ON DELETE SET NULL,
      province TEXT NOT NULL DEFAULT 'QC',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username));

    CREATE TABLE IF NOT EXISTS connections (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      provider TEXT NOT NULL CHECK (provider IN ('plaid', 'snaptrade')),
      institution_name TEXT NOT NULL,
      institution_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('connected', 'needs_reauth', 'error', 'disconnected')),
      encrypted_credentials TEXT NOT NULL,
      cursor TEXT,
      last_sync_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_connections_workspace ON connections(workspace);

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
      external_account_id TEXT,
      institution TEXT NOT NULL,
      name TEXT NOT NULL,
      mask TEXT,
      account_class TEXT NOT NULL CHECK (account_class IN ('banking', 'credit', 'investment', 'liability', 'asset')),
      subtype TEXT NOT NULL CHECK (subtype IN ('chequing', 'savings', 'credit_card', 'tfsa', 'rrsp', 'fhsa', 'non_reg', 'resp', 'mortgage', 'loan', 'loc', 'property', 'other')),
      currency TEXT NOT NULL CHECK (currency IN ('CAD', 'USD')),
      balance REAL NOT NULL DEFAULT 0,
      credit_limit REAL,
      apr REAL,
      minimum_payment REAL,
      is_hidden INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1)),
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'plaid', 'snaptrade', 'import', 'seed')),
      last_synced_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_accounts_workspace ON accounts(workspace);
    CREATE INDEX IF NOT EXISTS idx_accounts_connection ON accounts(connection_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_workspace_external ON accounts(workspace, external_account_id) WHERE external_account_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      external_tx_id TEXT,
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      merchant TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('CAD', 'USD')),
      amount_cad REAL NOT NULL,
      category TEXT NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('needs', 'wants', 'savings', 'income', 'transfer')),
      audit_tag TEXT CHECK (audit_tag IS NULL OR audit_tag IN ('remove', 'review', 'okay')),
      display_merchant TEXT,
      review_state TEXT CHECK (review_state IS NULL OR review_state IN ('pending', 'done')),
      duplicate_dismissed INTEGER NOT NULL DEFAULT 0,
      is_transfer INTEGER NOT NULL DEFAULT 0 CHECK (is_transfer IN (0, 1)),
      transfer_pair_id TEXT,
      is_recurring INTEGER NOT NULL DEFAULT 0 CHECK (is_recurring IN (0, 1)),
      pending INTEGER NOT NULL DEFAULT 0 CHECK (pending IN (0, 1)),
      notes TEXT,
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'plaid', 'snaptrade', 'import', 'seed')),
      import_batch_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_transactions_workspace ON transactions(workspace);
    CREATE INDEX IF NOT EXISTS idx_transactions_workspace_date ON transactions(workspace, date DESC);
    CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(account_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_workspace_external ON transactions(workspace, external_tx_id) WHERE external_tx_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS holdings (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      name TEXT NOT NULL,
      quantity REAL NOT NULL,
      avg_cost REAL NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('CAD', 'USD')),
      asset_class TEXT NOT NULL CHECK (asset_class IN ('equity', 'fixed_income', 'cash_equiv', 'reit', 'crypto', 'other')),
      sector TEXT NOT NULL,
      geography TEXT NOT NULL CHECK (geography IN ('Canada', 'US', 'International', 'Global')),
      target_weight REAL NOT NULL DEFAULT 0,
      annual_dividend_per_share REAL NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'plaid', 'snaptrade', 'import', 'seed')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_holdings_workspace ON holdings(workspace);
    CREATE INDEX IF NOT EXISTS idx_holdings_account ON holdings(account_id);
    CREATE INDEX IF NOT EXISTS idx_holdings_workspace_symbol ON holdings(workspace, symbol);

    CREATE TABLE IF NOT EXISTS investment_activities (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('buy', 'sell', 'dividend', 'deposit', 'withdrawal', 'fee', 'interest', 'split')),
      symbol TEXT,
      description TEXT NOT NULL,
      quantity REAL,
      price REAL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('CAD', 'USD')),
      fees REAL NOT NULL DEFAULT 0,
      external_activity_id TEXT,
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'plaid', 'snaptrade', 'import', 'seed')),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_investment_activities_workspace ON investment_activities(workspace);
    CREATE INDEX IF NOT EXISTS idx_investment_activities_workspace_date ON investment_activities(workspace, date DESC);
    CREATE INDEX IF NOT EXISTS idx_investment_activities_account ON investment_activities(account_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_investment_activities_workspace_external ON investment_activities(workspace, external_activity_id) WHERE external_activity_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS stock_quote_cache (
      cache_key TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_details_cache (
      symbol TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_alerts (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      symbol TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('above', 'below', 'move_pct', 'near_52w_high', 'near_52w_low')),
      threshold REAL NOT NULL,
      triggered_at TEXT,
      triggered_detail TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stock_alerts_workspace ON stock_alerts(workspace);

    CREATE TABLE IF NOT EXISTS stock_plans (
      workspace TEXT NOT NULL,
      symbol TEXT NOT NULL,
      target_buy REAL,
      target_sell REAL,
      thesis TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace, symbol)
    );

    CREATE TABLE IF NOT EXISTS market_quotes (
      symbol TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      price REAL NOT NULL,
      previous_close REAL NOT NULL,
      change_pct REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL CHECK (currency IN ('CAD', 'USD')),
      asset_type TEXT NOT NULL CHECK (asset_type IN ('etf', 'equity', 'fx', 'index')),
      source TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS benchmark_history (
      symbol TEXT NOT NULL,
      date TEXT NOT NULL,
      close REAL NOT NULL,
      PRIMARY KEY (symbol, date)
    );
    CREATE INDEX IF NOT EXISTS idx_benchmark_history_symbol_date ON benchmark_history(symbol, date ASC);

    CREATE TABLE IF NOT EXISTS portfolio_snapshots (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      date TEXT NOT NULL,
      total_value_cad REAL NOT NULL,
      contributions_cad REAL NOT NULL,
      cash_cad REAL NOT NULL DEFAULT 0,
      fx_rate REAL NOT NULL DEFAULT 1.385
    );
    CREATE INDEX IF NOT EXISTS idx_portfolio_snapshots_workspace ON portfolio_snapshots(workspace);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_portfolio_snapshots_workspace_date ON portfolio_snapshots(workspace, date);

    CREATE TABLE IF NOT EXISTS salary_profiles (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      name TEXT NOT NULL,
      pay_frequency TEXT NOT NULL CHECK (pay_frequency IN ('weekly', 'biweekly', 'semimonthly', 'monthly')),
      gross_per_pay REAL NOT NULL,
      net_per_pay REAL NOT NULL,
      deductions_json TEXT NOT NULL,
      employer_match_per_pay REAL NOT NULL DEFAULT 0,
      province TEXT NOT NULL DEFAULT 'QC',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_salary_profiles_workspace ON salary_profiles(workspace);

    CREATE TABLE IF NOT EXISTS budget_categories (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      name TEXT NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('needs', 'wants', 'savings', 'income', 'transfer')),
      parent_id TEXT REFERENCES budget_categories(id) ON DELETE CASCADE,
      monthly_limit REAL NOT NULL,
      color TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_budget_categories_workspace ON budget_categories(workspace);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_budget_categories_workspace_name ON budget_categories(workspace, name);

    CREATE TABLE IF NOT EXISTS budget_category_limits (
      workspace TEXT NOT NULL,
      category_id TEXT NOT NULL REFERENCES budget_categories(id) ON DELETE CASCADE,
      month TEXT NOT NULL,
      monthly_limit REAL NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace, category_id, month)
    );
    CREATE INDEX IF NOT EXISTS idx_budget_category_limits_ws_month ON budget_category_limits(workspace, month);

    CREATE TABLE IF NOT EXISTS categorization_rules (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      pattern TEXT NOT NULL,
      match_type TEXT NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains', 'starts_with', 'regex')),
      category TEXT NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('needs', 'wants', 'savings', 'income', 'transfer')),
      merchant_override TEXT,
      is_transfer INTEGER NOT NULL DEFAULT 0 CHECK (is_transfer IN (0, 1)),
      priority INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_categorization_rules_workspace ON categorization_rules(workspace);

    CREATE TABLE IF NOT EXISTS recurring_items (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      name TEXT NOT NULL,
      merchant TEXT NOT NULL,
      amount REAL NOT NULL,
      is_income INTEGER NOT NULL DEFAULT 0 CHECK (is_income IN (0, 1)),
      cadence TEXT NOT NULL CHECK (cadence IN ('weekly', 'biweekly', 'monthly', 'quarterly', 'annual')),
      category TEXT NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('needs', 'wants', 'savings', 'income', 'transfer')),
      next_due_date TEXT NOT NULL,
      last_seen_date TEXT,
      account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      auto_detected INTEGER NOT NULL DEFAULT 0 CHECK (auto_detected IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recurring_items_workspace ON recurring_items(workspace);

    CREATE TABLE IF NOT EXISTS savings_goals (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      name TEXT NOT NULL,
      target_amount REAL NOT NULL,
      current_amount REAL NOT NULL DEFAULT 0,
      monthly_contribution REAL NOT NULL DEFAULT 0,
      target_date TEXT,
      linked_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      auto_sync_balance INTEGER NOT NULL DEFAULT 0 CHECK (auto_sync_balance IN (0, 1)),
      priority INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_savings_goals_workspace ON savings_goals(workspace);

    CREATE TABLE IF NOT EXISTS registered_rooms (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      tax_year INTEGER NOT NULL,
      account_type TEXT NOT NULL CHECK (account_type IN ('tfsa', 'rrsp', 'fhsa')),
      annual_limit REAL NOT NULL,
      carry_forward_room REAL NOT NULL DEFAULT 0,
      ytd_contributions REAL NOT NULL DEFAULT 0,
      ytd_withdrawals REAL NOT NULL DEFAULT 0,
      ytd_mode TEXT NOT NULL DEFAULT 'auto' CHECK (ytd_mode IN ('auto', 'manual')),
      notes TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_registered_rooms_workspace ON registered_rooms(workspace);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_registered_rooms_workspace_year_type ON registered_rooms(workspace, tax_year, account_type);

    CREATE TABLE IF NOT EXISTS planning_scenarios (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      monthly_income REAL NOT NULL,
      monthly_expenses REAL NOT NULL,
      monthly_contribution REAL NOT NULL,
      current_net_worth REAL NOT NULL,
      current_invested REAL NOT NULL,
      current_debt REAL NOT NULL,
      debt_apr REAL NOT NULL,
      monthly_debt_payment REAL NOT NULL,
      expected_return_pct REAL NOT NULL,
      inflation_pct REAL NOT NULL,
      horizon_years INTEGER NOT NULL,
      extra_monthly_savings REAL NOT NULL DEFAULT 0,
      extra_debt_payment REAL NOT NULL DEFAULT 0,
      tfsa_annual_contribution REAL NOT NULL DEFAULT 0,
      rrsp_annual_contribution REAL NOT NULL DEFAULT 0,
      fhsa_annual_contribution REAL NOT NULL DEFAULT 0,
      safe_withdrawal_rate_pct REAL NOT NULL DEFAULT 4,
      annual_retirement_spending REAL,
      retirement_age INTEGER,
      current_age INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_planning_scenarios_workspace ON planning_scenarios(workspace);

    CREATE TABLE IF NOT EXISTS passkeys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      credential_id TEXT NOT NULL UNIQUE,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      transports TEXT,
      device_type TEXT,
      backed_up INTEGER NOT NULL DEFAULT 0 CHECK (backed_up IN (0, 1)),
      label TEXT NOT NULL DEFAULT 'Biometric Device',
      rp_id TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      actor_username TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      detail TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_passkeys_user_id ON passkeys(user_id);
  `);

  migrateWorkspaceCheckConstraints(db);
  migrateUsersRecoveryColumns(db);
  migrateIntegrationColumns(db);
  migratePasskeysRpIdColumn(db);
  migrateTransactionsAuditTagColumn(db);
  migrateTransactionsReviewColumns(db);
  backfillReviewColumns(db);
  migrateBudgetCategoriesParentId(db);
  migrateBudgetEnhancementColumns(db);
  backfillSavingsTransfersBucket(db);
  backfillHistoricalPortfolioSnapshots(db);
}

function getTableColumns(db: DatabaseSync, table: string): Set<string> {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(cols.map((c) => c.name));
}

function migrateIntegrationColumns(db: DatabaseSync): void {
  const userCols = getTableColumns(db, 'users');
  if (!userCols.has('province')) {
    db.exec(`ALTER TABLE users ADD COLUMN province TEXT NOT NULL DEFAULT 'QC';`);
  }

  const goalCols = getTableColumns(db, 'savings_goals');
  if (!goalCols.has('auto_sync_balance')) {
    db.exec(
      `ALTER TABLE savings_goals ADD COLUMN auto_sync_balance INTEGER NOT NULL DEFAULT 0 CHECK (auto_sync_balance IN (0, 1));`,
    );
  }

  const roomCols = getTableColumns(db, 'registered_rooms');
  if (!roomCols.has('ytd_mode')) {
    db.exec(
      `ALTER TABLE registered_rooms ADD COLUMN ytd_mode TEXT NOT NULL DEFAULT 'auto' CHECK (ytd_mode IN ('auto', 'manual'));`,
    );
  }

  const scenarioCols = getTableColumns(db, 'planning_scenarios');
  if (!scenarioCols.has('safe_withdrawal_rate_pct')) {
    db.exec(`ALTER TABLE planning_scenarios ADD COLUMN safe_withdrawal_rate_pct REAL NOT NULL DEFAULT 4;`);
  }
  if (!scenarioCols.has('annual_retirement_spending')) {
    db.exec(`ALTER TABLE planning_scenarios ADD COLUMN annual_retirement_spending REAL;`);
  }

  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_transactions_import_batch ON transactions(workspace, import_batch_id) WHERE import_batch_id IS NOT NULL;`,
  );
}

function migratePasskeysRpIdColumn(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(passkeys)`).all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('rp_id')) {
    db.exec(`ALTER TABLE passkeys ADD COLUMN rp_id TEXT;`);
  }
}

function migrateBudgetCategoriesParentId(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(budget_categories)`).all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('parent_id')) {
    db.exec(`ALTER TABLE budget_categories ADD COLUMN parent_id TEXT REFERENCES budget_categories(id) ON DELETE CASCADE;`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_budget_categories_parent_id ON budget_categories(parent_id);`);
}

function migrateBudgetEnhancementColumns(db: DatabaseSync): void {
  const budgetCols = getTableColumns(db, 'budget_categories');
  if (!budgetCols.has('rollover_enabled')) {
    db.exec(`ALTER TABLE budget_categories ADD COLUMN rollover_enabled INTEGER NOT NULL DEFAULT 0;`);
  }

  const ruleCols = getTableColumns(db, 'categorization_rules');
  if (!ruleCols.has('clean_payee')) {
    db.exec(`ALTER TABLE categorization_rules ADD COLUMN clean_payee TEXT;`);
  }
  if (!ruleCols.has('split_pct')) {
    db.exec(`ALTER TABLE categorization_rules ADD COLUMN split_pct REAL;`);
  }
  if (!ruleCols.has('shared_label')) {
    db.exec(`ALTER TABLE categorization_rules ADD COLUMN shared_label TEXT;`);
  }
  if (!ruleCols.has('priority')) {
    db.exec(`ALTER TABLE categorization_rules ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!ruleCols.has('is_shared')) {
    db.exec(`ALTER TABLE categorization_rules ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 0;`);
  }
}

function migrateTransactionsAuditTagColumn(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(transactions)`).all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('audit_tag')) {
    db.exec(
      `ALTER TABLE transactions ADD COLUMN audit_tag TEXT CHECK (audit_tag IS NULL OR audit_tag IN ('remove', 'review', 'okay'));`,
    );
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_transactions_workspace_audit_tag ON transactions(workspace, audit_tag);`,
  );
}

function migrateTransactionsReviewColumns(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(transactions)`).all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('display_merchant')) {
    db.exec(`ALTER TABLE transactions ADD COLUMN display_merchant TEXT;`);
  }
  if (!names.has('review_state')) {
    db.exec(
      `ALTER TABLE transactions ADD COLUMN review_state TEXT CHECK (review_state IS NULL OR review_state IN ('pending','done'));`,
    );
  }
  if (!names.has('duplicate_dismissed')) {
    db.exec(`ALTER TABLE transactions ADD COLUMN duplicate_dismissed INTEGER NOT NULL DEFAULT 0;`);
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_transactions_review ON transactions(workspace, review_state);`,
  );
}

/** Idempotent: only touches rows whose display_merchant is still NULL (all workspaces). */
export function backfillReviewColumns(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT id, merchant, category, is_transfer, transfer_pair_id FROM transactions WHERE display_merchant IS NULL`,
    )
    .all() as Array<Record<string, unknown>>;
  if (rows.length === 0) return;
  const upd = db.prepare(
    `UPDATE transactions SET display_merchant = ?, review_state = ? WHERE id = ? AND display_merchant IS NULL`,
  );
  db.exec('SAVEPOINT backfill_review');
  try {
    for (const r of rows) {
      const pending =
        r.category === 'Uncategorized' && Number(r.is_transfer) === 0 && !r.transfer_pair_id;
      upd.run(cleanMerchantName(String(r.merchant ?? '')), pending ? 'pending' : 'done', String(r.id));
    }
    db.exec('RELEASE backfill_review');
  } catch (e) {
    db.exec('ROLLBACK TO backfill_review');
    db.exec('RELEASE backfill_review');
    throw e;
  }
}

function migrateUsersRecoveryColumns(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('recovery_phone')) {
    db.exec(`ALTER TABLE users ADD COLUMN recovery_phone TEXT;`);
  }
  if (!names.has('recovery_email')) {
    db.exec(`ALTER TABLE users ADD COLUMN recovery_email TEXT;`);
  }
  if (!names.has('date_of_birth')) {
    db.exec(`ALTER TABLE users ADD COLUMN date_of_birth TEXT;`);
  }
  if (!names.has('household_opt_in')) {
    db.exec(
      `ALTER TABLE users ADD COLUMN household_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (household_opt_in IN (0, 1));`,
    );
  }
  if (!names.has('household_id')) {
    db.exec(
      `ALTER TABLE users ADD COLUMN household_id TEXT REFERENCES households(id) ON DELETE SET NULL;`,
    );
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_users_recovery_phone ON users(recovery_phone);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_users_recovery_email_lower ON users(LOWER(recovery_email));`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_users_household_id ON users(household_id);`);

  // Ensure legacy opted-in users are migrated into a default household
  const legacyOptedIn = db
    .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE household_opt_in = 1 AND household_id IS NULL`)
    .get() as { cnt?: number } | undefined;
  if (Number(legacyOptedIn?.cnt ?? 0) > 0) {
    const now = new Date().toISOString();
    const existingDefault = db
      .prepare(`SELECT id FROM households WHERE id = 'hh-default'`)
      .get() as { id?: string } | undefined;
    if (!existingDefault?.id) {
      db.prepare(
        `INSERT INTO households (id, name, invite_code, created_by_user_id, created_at, updated_at)
         VALUES ('hh-default', 'Shared Household', 'HOME-0001', NULL, ?, ?)`,
      ).run(now, now);
    }
    db.prepare(
      `UPDATE users SET household_id = 'hh-default', updated_at = ? WHERE household_opt_in = 1 AND household_id IS NULL`,
    ).run(now);
  }
}

const USER_HISTORICAL_PORTFOLIO_SNAPSHOTS: ReadonlyArray<readonly [string, number]> = [
  ['2025-09-10', 18905],
  ['2025-09-11', 18953],
  ['2025-09-12', 18990],
  ['2025-09-23', 19713],
  ['2025-10-02', 20050],
  ['2025-10-08', 20265],
  ['2025-10-14', 20223],
  ['2025-10-15', 20392],
  ['2025-10-16', 20650],
  ['2025-10-20', 20552],
  ['2025-10-22', 19868],
  ['2025-10-23', 20030],
  ['2025-10-24', 20111],
  ['2025-10-29', 20144],
  ['2025-10-31', 20023],
  ['2025-11-05', 19696],
  ['2025-11-10', 19925],
  ['2025-11-12', 20027],
  ['2025-11-20', 19803],
  ['2025-11-27', 20087],
  ['2025-11-28', 20213],
  ['2025-12-02', 20231],
  ['2025-12-03', 20300],
  ['2025-12-09', 20280],
  ['2025-12-10', 20355],
  ['2025-12-12', 20540],
  ['2025-12-16', 20340],
  ['2025-12-18', 20525],
  ['2025-12-19', 20610],
  ['2025-12-25', 20820],
  ['2025-12-26', 20955],
  ['2025-12-30', 20975],
  ['2026-01-05', 21150],
  ['2026-01-06', 21335],
  ['2026-01-09', 21555],
  ['2026-01-12', 21790],
  ['2026-01-13', 21840],
  ['2026-01-14', 22155],
  ['2026-01-23', 22515],
  ['2026-01-26', 23200],
  ['2026-01-28', 23400],
  ['2026-02-03', 22065],
  ['2026-02-09', 21947],
  ['2026-03-16', 22200],
  ['2026-04-03', 22328],
  ['2026-04-10', 22825],
  ['2026-04-16', 23226],
  ['2026-04-17', 23460],
  ['2026-04-30', 23290],
  ['2026-05-11', 24290],
  ['2026-05-20', 24415],
  ['2026-05-26', 25000],
  ['2026-06-18', 25930],
  ['2026-06-22', 26310],
  ['2026-07-21', 25000],
  ['2026-08-13', 25120],
  ['2026-08-18', 24747],
  ['2026-09-03', 25015],
  ['2026-09-30', 26375],
  ['2026-10-12', 27190],
];

function backfillHistoricalPortfolioSnapshots(db: DatabaseSync): void {
  const jayAdmin = db
    .prepare(
      `SELECT id FROM users
       WHERE is_admin = 1
       ORDER BY created_at ASC
       LIMIT 1`,
    )
    .get() as { id: string } | undefined;

  const allowedWorkspaces = new Set<string>(['live']);
  if (jayAdmin?.id) {
    allowedWorkspaces.add(`u:${jayAdmin.id}:live`);
  }

  const liveWorkspaces = db
    .prepare(
      `SELECT DISTINCT workspace
       FROM accounts
       WHERE account_class = 'investment'`,
    )
    .all() as Array<{ workspace: string }>;

  const targetWorkspaces = liveWorkspaces.filter((row) => allowedWorkspaces.has(row.workspace));
  if (targetWorkspaces.length === 0) return;

  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO portfolio_snapshots
       (id, workspace, date, total_value_cad, contributions_cad, cash_cad, fx_rate)
     VALUES (?, ?, ?, ?, ?, 0, 1.385)`,
  );

  for (const row of targetWorkspaces) {
    for (const [date, valueCad] of USER_HISTORICAL_PORTFOLIO_SNAPSHOTS) {
      insertStmt.run(`hist-snap-${row.workspace}-${date}`, row.workspace, date, valueCad, valueCad);
    }
  }
}

function backfillSavingsTransfersBucket(db: DatabaseSync): void {
  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE transactions
     SET bucket = 'savings',
         updated_at = ?
     WHERE bucket != 'savings'
       AND (
         LOWER(category) LIKE '%saving%'
         OR (
           (is_transfer = 1 OR bucket = 'transfer')
           AND (
             LOWER(merchant) LIKE '%tfsa%'
             OR LOWER(description) LIKE '%tfsa%'
             OR LOWER(merchant) LIKE '%celi%'
             OR LOWER(description) LIKE '%celi%'
             OR account_id IN (SELECT id FROM accounts WHERE subtype = 'tfsa')
             OR transfer_pair_id IN (
               SELECT t2.id
               FROM transactions t2
               JOIN accounts a2 ON a2.id = t2.account_id
               WHERE a2.subtype = 'tfsa'
             )
           )
         )
       )`,
  ).run(nowIso);
}

function migrateWorkspaceCheckConstraints(db: DatabaseSync): void {
  const legacyTables = db
    .prepare(
      `SELECT name, sql FROM sqlite_master
       WHERE type = 'table'
         AND name != 'users'
         AND sql LIKE '%workspace IN (''demo'', ''live'')%'`,
    )
    .all() as Array<{ name: string; sql: string }>;

  if (legacyTables.length === 0) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const tbl of legacyTables) {
      const indexes = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL`,
        )
        .all(tbl.name) as Array<{ sql: string }>;

      const tempName = `${tbl.name}__migr_${Date.now()}`;
      const newCreateSql = tbl.sql
        .replace(
          new RegExp(`CREATE TABLE\\s+(?:"?${tbl.name}"?)`, 'i'),
          `CREATE TABLE "${tempName}"`,
        )
        .replace(/\s+CHECK\s*\(\s*workspace\s+IN\s*\(\s*'demo'\s*,\s*'live'\s*\)\s*\)/gi, '');

      db.exec(newCreateSql);
      db.exec(`INSERT INTO "${tempName}" SELECT * FROM "${tbl.name}";`);
      db.exec(`DROP TABLE "${tbl.name}";`);
      db.exec(`ALTER TABLE "${tempName}" RENAME TO "${tbl.name}";`);
      for (const idx of indexes) {
        db.exec(idx.sql);
      }
    }
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback failure
    }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}
