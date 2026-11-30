const db = require('../config/db');

const migrationSql = `
-- 1. Net Worth & Asset Snapshots
CREATE TABLE IF NOT EXISTS asset_snapshots (
    id SERIAL PRIMARY KEY,
    timestamp BIGINT NOT NULL,
    recorded_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    pocket_money NUMERIC(16, 2) NOT NULL DEFAULT 0,
    city_bank NUMERIC(16, 2) NOT NULL DEFAULT 0,
    cayman_bank NUMERIC(16, 2) NOT NULL DEFAULT 0,
    faction_vault NUMERIC(16, 2) NOT NULL DEFAULT 0,
    points_value NUMERIC(16, 2) NOT NULL DEFAULT 0,
    casino_chips NUMERIC(16, 2) NOT NULL DEFAULT 0,
    stock_value NUMERIC(16, 2) NOT NULL DEFAULT 0,
    total_net_worth NUMERIC(18, 2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_snapshots_timestamp ON asset_snapshots(timestamp DESC);

-- 2. Torn City Bank Investments
CREATE TABLE IF NOT EXISTS bank_investments (
    id SERIAL PRIMARY KEY,
    started_timestamp BIGINT NOT NULL,
    maturity_timestamp BIGINT NOT NULL,
    duration_days INT NOT NULL,
    principal NUMERIC(16, 2) NOT NULL,
    interest_rate NUMERIC(6, 3) NOT NULL,
    expected_profit NUMERIC(16, 2) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active', -- 'active' | 'matured' | 'collected'
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. Mugging Casualties & Attacks Tracker
CREATE TABLE IF NOT EXISTS muggings (
    id SERIAL PRIMARY KEY,
    log_id VARCHAR(64) UNIQUE NOT NULL,
    timestamp BIGINT NOT NULL,
    is_incoming BOOLEAN NOT NULL DEFAULT TRUE, -- TRUE = you were mugged; FALSE = you mugged someone
    target_id INT,
    target_name VARCHAR(100),
    amount NUMERIC(16, 2) NOT NULL,
    is_stealth BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_muggings_timestamp ON muggings(timestamp DESC);

-- 4. Faction Vault Transactions
CREATE TABLE IF NOT EXISTS faction_vault_logs (
    id SERIAL PRIMARY KEY,
    log_id VARCHAR(64) UNIQUE NOT NULL,
    timestamp BIGINT NOT NULL,
    action_type VARCHAR(20) NOT NULL, -- 'deposit' | 'withdrawal'
    amount NUMERIC(16, 2) NOT NULL,
    balance_after NUMERIC(16, 2),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 5. Complete Financial Activity Logs (Permanent Deduplicated Storage)
CREATE TABLE IF NOT EXISTS archived_logs (
    id SERIAL PRIMARY KEY,
    log_id VARCHAR(64) UNIQUE NOT NULL,
    timestamp BIGINT NOT NULL,
    log_code INT NOT NULL,
    category VARCHAR(50),
    title TEXT NOT NULL,
    data_payload JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_archived_logs_timestamp ON archived_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_archived_logs_code ON archived_logs(log_code);

-- 6. Itemized Inventory & COGS Matching
CREATE TABLE IF NOT EXISTS inventory_items (
    id SERIAL PRIMARY KEY,
    item_id INT NOT NULL,
    item_name VARCHAR(150) NOT NULL,
    country VARCHAR(100) DEFAULT 'Torn City',
    qty_bought INT NOT NULL DEFAULT 0,
    total_buy_cost NUMERIC(16, 2) NOT NULL DEFAULT 0,
    qty_sold INT NOT NULL DEFAULT 0,
    total_revenue NUMERIC(16, 2) NOT NULL DEFAULT 0,
    fees_paid NUMERIC(16, 2) NOT NULL DEFAULT 0,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT unique_item_name UNIQUE (item_name)
);

-- 7. Cayman Offshore Bank Transactions
CREATE TABLE IF NOT EXISTS cayman_logs (
    id SERIAL PRIMARY KEY,
    log_id VARCHAR(64) UNIQUE NOT NULL,
    timestamp BIGINT NOT NULL,
    action_type VARCHAR(20) NOT NULL, -- 'deposit' | 'withdrawal'
    amount NUMERIC(16, 2) NOT NULL,
    balance_after NUMERIC(16, 2),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_cayman_logs_timestamp ON cayman_logs(timestamp DESC);
`;

async function runMigration() {
  console.log('🚀 Running database migrations for TornTreasury...');
  try {
    await db.query(migrationSql);
    console.log('✅ All tables and indexes migrated successfully!');
  } catch (error) {
    console.error('❌ Migration failed:', error);
    process.exit(1);
  } finally {
    await db.pool.end();
  }
}

if (require.main === module) {
  runMigration();
}

module.exports = runMigration;
