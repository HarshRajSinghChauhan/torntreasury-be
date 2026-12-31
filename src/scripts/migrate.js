const crypto = require('crypto');
const bcrypt = require('bcrypt');
const db = require('../config/db');
const env = require('../config/env');
const { encryptSecret } = require('../utils/crypto');

const OWNER_EMAIL = 'harshraj.singhchauhan567@gmail.com';
const OWNER_INITIAL_PASSWORD = 'Aura@Admin123';

const baseTablesSql = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 0. Users Table (Multi-User UUID Accounts)
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    torn_api_key TEXT,
    role VARCHAR(20) NOT NULL DEFAULT 'user',
    last_synced_at BIGINT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- 1. Net Worth & Asset Snapshots
CREATE TABLE IF NOT EXISTS asset_snapshots (
    id SERIAL PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    timestamp BIGINT NOT NULL,
    recorded_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    pocket_money NUMERIC(16, 2) NOT NULL DEFAULT 0,
    city_bank NUMERIC(16, 2) NOT NULL DEFAULT 0,
    cayman_bank NUMERIC(16, 2) NOT NULL DEFAULT 0,
    faction_vault NUMERIC(16, 2) NOT NULL DEFAULT 0,
    points_value NUMERIC(16, 2) NOT NULL DEFAULT 0,
    casino_chips NUMERIC(16, 2) NOT NULL DEFAULT 0,
    stock_value NUMERIC(16, 2) NOT NULL DEFAULT 0,
    items_value NUMERIC(16, 2) NOT NULL DEFAULT 0,
    total_net_worth NUMERIC(18, 2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_snapshots_timestamp ON asset_snapshots(timestamp DESC);

-- 2. Torn City Bank Investments
CREATE TABLE IF NOT EXISTS bank_investments (
    id SERIAL PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    started_timestamp BIGINT NOT NULL,
    maturity_timestamp BIGINT NOT NULL,
    duration_days INT NOT NULL,
    principal NUMERIC(16, 2) NOT NULL,
    interest_rate NUMERIC(6, 3) NOT NULL,
    expected_profit NUMERIC(16, 2) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. Mugging Casualties & Attacks Tracker
CREATE TABLE IF NOT EXISTS muggings (
    id SERIAL PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    log_id VARCHAR(64) NOT NULL,
    timestamp BIGINT NOT NULL,
    is_incoming BOOLEAN NOT NULL DEFAULT TRUE,
    target_id INT,
    target_name VARCHAR(100),
    amount NUMERIC(16, 2) NOT NULL,
    is_stealth BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_muggings_timestamp ON muggings(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_muggings_user_ts ON muggings(user_id, timestamp DESC, id DESC);

-- 4. Faction Vault Transactions
CREATE TABLE IF NOT EXISTS faction_vault_logs (
    id SERIAL PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    log_id VARCHAR(64) NOT NULL,
    timestamp BIGINT NOT NULL,
    action_type VARCHAR(20) NOT NULL,
    amount NUMERIC(16, 2) NOT NULL,
    balance_after NUMERIC(16, 2),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_vault_user_ts ON faction_vault_logs(user_id, timestamp DESC, id DESC);

-- 5. Complete Financial Activity Logs
CREATE TABLE IF NOT EXISTS archived_logs (
    id SERIAL PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    log_id VARCHAR(64) NOT NULL,
    timestamp BIGINT NOT NULL,
    log_code INT NOT NULL,
    category VARCHAR(50),
    title TEXT NOT NULL,
    data_payload JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_archived_logs_timestamp ON archived_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_archived_logs_code ON archived_logs(log_code);
CREATE INDEX IF NOT EXISTS idx_archived_logs_user_ts ON archived_logs(user_id, timestamp DESC, id DESC);

-- 6. Itemized Inventory & COGS Matching
CREATE TABLE IF NOT EXISTS inventory_items (
    id SERIAL PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    item_id INT NOT NULL,
    item_name VARCHAR(150) NOT NULL,
    country VARCHAR(100) DEFAULT 'Torn City',
    qty_bought INT NOT NULL DEFAULT 0,
    total_buy_cost NUMERIC(16, 2) NOT NULL DEFAULT 0,
    qty_sold INT NOT NULL DEFAULT 0,
    total_revenue NUMERIC(16, 2) NOT NULL DEFAULT 0,
    fees_paid NUMERIC(16, 2) NOT NULL DEFAULT 0,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 7. Cayman Offshore Bank Transactions
CREATE TABLE IF NOT EXISTS cayman_logs (
    id SERIAL PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    log_id VARCHAR(64) NOT NULL,
    timestamp BIGINT NOT NULL,
    action_type VARCHAR(20) NOT NULL,
    amount NUMERIC(16, 2) NOT NULL,
    balance_after NUMERIC(16, 2),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_cayman_logs_timestamp ON cayman_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_cayman_user_ts ON cayman_logs(user_id, timestamp DESC, id DESC);

-- 8. Ranked War Scoreboards
CREATE TABLE IF NOT EXISTS ranked_wars (
    id SERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    war_id INT NOT NULL,
    user_faction_id INT,
    user_faction_name VARCHAR(120),
    enemy_faction_id INT,
    enemy_faction_name VARCHAR(120),
    user_score INT NOT NULL DEFAULT 0,
    enemy_score INT NOT NULL DEFAULT 0,
    user_chain INT NOT NULL DEFAULT 0,
    enemy_chain INT NOT NULL DEFAULT 0,
    target_score INT NOT NULL DEFAULT 0,
    start_timestamp BIGINT NOT NULL,
    end_timestamp BIGINT NOT NULL DEFAULT 0,
    winner_faction_id INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ranked_wars_user_war_unique UNIQUE (user_id, war_id)
);
CREATE INDEX IF NOT EXISTS idx_ranked_wars_user_start ON ranked_wars(user_id, start_timestamp DESC);

-- 9. War & Outside Attack Hits Telemetry
CREATE TABLE IF NOT EXISTS war_hits (
    id SERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attack_id BIGINT NOT NULL,
    attack_code VARCHAR(64),
    timestamp_started BIGINT NOT NULL,
    timestamp_ended BIGINT NOT NULL,
    is_outgoing BOOLEAN NOT NULL,
    attacker_id INT,
    attacker_name VARCHAR(100),
    attacker_faction_id INT,
    attacker_faction_name VARCHAR(120),
    defender_id INT,
    defender_name VARCHAR(100),
    defender_faction_id INT,
    defender_faction_name VARCHAR(120),
    result VARCHAR(40) NOT NULL,
    is_ranked_war BOOLEAN NOT NULL DEFAULT FALSE,
    is_raid BOOLEAN NOT NULL DEFAULT FALSE,
    is_stealth BOOLEAN NOT NULL DEFAULT FALSE,
    chain INT NOT NULL DEFAULT 0,
    respect_gain NUMERIC(10, 2) NOT NULL DEFAULT 0,
    respect_loss NUMERIC(10, 2) NOT NULL DEFAULT 0,
    fair_fight NUMERIC(6, 2) NOT NULL DEFAULT 1,
    war_modifier NUMERIC(6, 2) NOT NULL DEFAULT 1,
    retaliation_modifier NUMERIC(6, 2) NOT NULL DEFAULT 1,
    group_modifier NUMERIC(6, 2) NOT NULL DEFAULT 1,
    overseas_modifier NUMERIC(6, 2) NOT NULL DEFAULT 1,
    chain_bonus_modifier NUMERIC(6, 2) NOT NULL DEFAULT 1,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT war_hits_user_attack_unique UNIQUE (user_id, attack_id)
);
CREATE INDEX IF NOT EXISTS idx_war_hits_user_ended ON war_hits(user_id, timestamp_ended DESC);

-- 10. User Addiction & Job Points State
CREATE TABLE IF NOT EXISTS user_addiction_state (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    company_name VARCHAR(150) DEFAULT '',
    company_type INT NOT NULL DEFAULT 0,
    company_job_points INT NOT NULL DEFAULT 0,
    faction_toleration_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
    merit_mitigation_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
    custom_mitigation_pct NUMERIC(5, 2),
    lifetime_rehabs INT NOT NULL DEFAULT 0,
    rehab_cost_discount_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
    planned_xan_per_day INT NOT NULL DEFAULT 2,
    rehab_threshold_ap INT NOT NULL DEFAULT 100,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 11. Player-to-Player Transfer User Comments
CREATE TABLE IF NOT EXISTS player_transfer_comments (
    id SERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    log_id VARCHAR(64) NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT player_transfer_comments_user_log_unique UNIQUE (user_id, log_id)
);
CREATE INDEX IF NOT EXISTS idx_player_transfer_comments_user ON player_transfer_comments(user_id);

-- 12. Shared Torn Player Name Cache
CREATE TABLE IF NOT EXISTS torn_player_cache (
    player_id INT PRIMARY KEY,
    player_name VARCHAR(100) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 13. Shared Torn Property Catalog
CREATE TABLE IF NOT EXISTS torn_property_catalog (
    property_type INT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    cost NUMERIC(16, 2) NOT NULL DEFAULT 0,
    happy INT NOT NULL DEFAULT 0,
    base_upkeep NUMERIC(16, 2) NOT NULL DEFAULT 0,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 14. User Live Property & Unpaid Upkeep State
CREATE TABLE IF NOT EXISTS user_properties_state (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    active_property_id INT,
    active_property_name VARCHAR(120),
    unpaid_fees NUMERIC(16, 2) NOT NULL DEFAULT 0,
    properties_payload JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 15. User Weekly Budget Settings & Auto-Synced Bank Rate Metadata
CREATE TABLE IF NOT EXISTS user_budget_settings (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    weekly_savings_goal NUMERIC(16, 2) NOT NULL DEFAULT 5000000,
    weekly_income_goal NUMERIC(16, 2) NOT NULL DEFAULT 0,
    weekly_expense_budget NUMERIC(16, 2) NOT NULL DEFAULT 0,
    vault_emergency_target NUMERIC(16, 2) NOT NULL DEFAULT 0,
    travel_accounting_mode VARCHAR(20) NOT NULL DEFAULT 'net_profit',
    week_end_day INT,
    weekly_flights_goal INT NOT NULL DEFAULT 0,
    flights_goal_country_id INT,
    planned_travel_stock_cost NUMERIC(16, 2) NOT NULL DEFAULT 0,
    auto_renew BOOLEAN NOT NULL DEFAULT TRUE,
    cycle_mode VARCHAR(20) NOT NULL DEFAULT 'calendar_week',
    include_travel_costs_in_expense BOOLEAN NOT NULL DEFAULT TRUE,
    bank_base_rates JSONB NOT NULL DEFAULT '{}'::jsonb,
    bank_merits INT NOT NULL DEFAULT 0,
    has_tci_stock BOOLEAN NOT NULL DEFAULT FALSE,
    bank_cap NUMERIC(16, 2) NOT NULL DEFAULT 2000000000,
    bank_rates_updated_at TIMESTAMP WITH TIME ZONE,
    bank_term_preference VARCHAR(5) NOT NULL DEFAULT 'auto',
    weekly_reinvest_override NUMERIC(16, 2),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 16. User Recurring Weekly Budget Items
CREATE TABLE IF NOT EXISTS user_budget_items (
    id SERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label VARCHAR(120) NOT NULL,
    category VARCHAR(30) NOT NULL DEFAULT 'item',
    item_id INT,
    planned_qty INT NOT NULL DEFAULT 1,
    unit_price NUMERIC(16, 2) NOT NULL DEFAULT 0,
    weekly_budget NUMERIC(16, 2) NOT NULL DEFAULT 0,
    sort_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_user_budget_items_user ON user_budget_items(user_id);

-- 17. Global Shared Torn Item Catalog (updated once daily)
CREATE TABLE IF NOT EXISTS torn_item_catalog (
    item_id INT PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    category VARCHAR(80) NOT NULL DEFAULT 'Other',
    buy_price BIGINT NOT NULL DEFAULT 0,
    sell_price BIGINT NOT NULL DEFAULT 0,
    market_value BIGINT NOT NULL DEFAULT 0,
    is_tradeable BOOLEAN NOT NULL DEFAULT TRUE,
    zero_mv_since DATE,
    mv_date DATE,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 18. Global Daily MV Price History (stores market_value > 0 only, batched 1 UNNEST/day)
CREATE TABLE IF NOT EXISTS torn_item_price_history (
    item_id INT NOT NULL,
    price_date DATE NOT NULL,
    market_value BIGINT NOT NULL,
    PRIMARY KEY (item_id, price_date)
);

-- 19. Per-User Cached Live Inventory Snapshot (/v2/user/inventory)
CREATE TABLE IF NOT EXISTS user_inventory_snapshots (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    items_payload JSONB NOT NULL DEFAULT '[]'::jsonb,
    categories_fetched INT NOT NULL DEFAULT 0,
    total_unique INT NOT NULL DEFAULT 0,
    fetched_at BIGINT NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 20. Per-User Manual Inventory Locks (supports partial quantities)
CREATE TABLE IF NOT EXISTS user_inventory_locks (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INT NOT NULL,
    locked_qty INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, item_id)
);

-- 21. Per-User Sell Calculator Preferences (default trade %, market fee %, category overrides)
CREATE TABLE IF NOT EXISTS user_inventory_settings (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    default_trade_pct NUMERIC(6, 2) NOT NULL DEFAULT 98,
    market_fee_pct NUMERIC(5, 2) NOT NULL DEFAULT 5,
    category_trade_pcts JSONB NOT NULL DEFAULT '{}'::jsonb,
    sell_advisor_prefs JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
`;

const DATA_TABLES = [
  'asset_snapshots',
  'bank_investments',
  'muggings',
  'faction_vault_logs',
  'archived_logs',
  'inventory_items',
  'cayman_logs'
];

async function runMigration() {
  console.log('🚀 Running multi-user UUID database migration for TornTreasury...');
  const client = await db.pool.connect();

  try {
    await client.query('BEGIN');

    // Capture pre-migration counts for existing tables
    const preCounts = {};
    for (const tbl of DATA_TABLES) {
      const exists = await client.query(`SELECT to_regclass($1) AS reg`, [tbl]);
      if (exists.rows[0].reg) {
        const cnt = await client.query(`SELECT COUNT(*) FROM ${tbl}`);
        preCounts[tbl] = parseInt(cnt.rows[0].count, 10);
      } else {
        preCounts[tbl] = 0;
      }
    }
    console.log('📊 Pre-migration row counts:', preCounts);

    // Ensure base tables exist
    await client.query(baseTablesSql);

    // Ensure items_value exists on asset_snapshots
    await client.query(`ALTER TABLE asset_snapshots ADD COLUMN IF NOT EXISTS items_value NUMERIC(16, 2) NOT NULL DEFAULT 0`);

    // Ensure applied_mitigation_pct exists on archived_logs so future perk upgrades don't rewrite historical drug AP
    await client.query(`ALTER TABLE archived_logs ADD COLUMN IF NOT EXISTS applied_mitigation_pct NUMERIC(5, 2)`);

    // Ensure rehab planner columns exist on user_addiction_state
    await client.query(`ALTER TABLE user_addiction_state ADD COLUMN IF NOT EXISTS lifetime_rehabs INT NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE user_addiction_state ADD COLUMN IF NOT EXISTS rehab_cost_discount_pct NUMERIC(5, 2) NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE user_addiction_state ADD COLUMN IF NOT EXISTS planned_xan_per_day INT NOT NULL DEFAULT 2`);
    await client.query(`ALTER TABLE user_addiction_state ADD COLUMN IF NOT EXISTS rehab_threshold_ap INT NOT NULL DEFAULT 100`);

    // Ensure waterfall goal & weekday columns exist on user_budget_settings
    await client.query(`ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS weekly_income_goal NUMERIC(16, 2) NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS vault_emergency_target NUMERIC(16, 2) NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS travel_accounting_mode VARCHAR(20) NOT NULL DEFAULT 'net_profit'`);
    await client.query(`ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS week_end_day INT`);
    await client.query(`ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS weekly_flights_goal INT NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS flights_goal_country_id INT`);
    await client.query(`ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS planned_travel_stock_cost NUMERIC(16, 2) NOT NULL DEFAULT 0`);

    // Ensure sell_advisor_prefs exists on user_inventory_settings
    await client.query(`ALTER TABLE user_inventory_settings ADD COLUMN IF NOT EXISTS sell_advisor_prefs JSONB NOT NULL DEFAULT '{}'::jsonb`);

    // Ensure owner account exists with UUID and bcrypt hashed password
    let ownerRes = await client.query(`SELECT id, torn_api_key FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`, [OWNER_EMAIL]);
    let ownerId;

    const validEnvKey = (
      env.TORN_API_KEY &&
      env.TORN_API_KEY !== 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' &&
      env.TORN_API_KEY !== 'YOUR_TORN_FULL_ACCESS_KEY'
    ) ? env.TORN_API_KEY.trim() : null;

    if (ownerRes.rows.length === 0) {
      ownerId = crypto.randomUUID();
      const passwordHash = await bcrypt.hash(OWNER_INITIAL_PASSWORD, 10);
      const encryptedKey = validEnvKey ? encryptSecret(validEnvKey) : null;

      await client.query(
        `INSERT INTO users (id, email, password_hash, torn_api_key, role)
         VALUES ($1, $2, $3, $4, 'admin')`,
        [ownerId, OWNER_EMAIL.toLowerCase(), passwordHash, encryptedKey]
      );
      console.log(`👤 Created admin owner user: ${OWNER_EMAIL} (UUID: ${ownerId})`);
    } else {
      ownerId = ownerRes.rows[0].id;
      if (!ownerRes.rows[0].torn_api_key && validEnvKey) {
        await client.query(
          `UPDATE users SET torn_api_key = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
          [encryptSecret(validEnvKey), ownerId]
        );
      }
      console.log(`👤 Found existing owner user: ${OWNER_EMAIL} (UUID: ${ownerId})`);
    }

    // Add user_id column, backfill NULLs to ownerId, add FK, NOT NULL, and index on all 7 tables
    for (const tbl of DATA_TABLES) {
      await client.query(`ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS user_id UUID`);
      await client.query(`UPDATE ${tbl} SET user_id = $1 WHERE user_id IS NULL`, [ownerId]);
      await client.query(`ALTER TABLE ${tbl} ALTER COLUMN user_id SET NOT NULL`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_${tbl}_user_id ON ${tbl}(user_id)`);

      const fkName = `fk_${tbl}_user`;
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${fkName}') THEN
            ALTER TABLE ${tbl} ADD CONSTRAINT ${fkName} FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
          END IF;
        END $$;
      `);
    }

    // Migrate legacy single-column UNIQUE constraints to composite per-user UNIQUE constraints
    const uniqueMigrations = [
      { table: 'muggings', oldCon: 'muggings_log_id_key', newCon: 'muggings_user_log_unique', cols: '(user_id, log_id)' },
      { table: 'faction_vault_logs', oldCon: 'faction_vault_logs_log_id_key', newCon: 'faction_vault_logs_user_log_unique', cols: '(user_id, log_id)' },
      { table: 'archived_logs', oldCon: 'archived_logs_log_id_key', newCon: 'archived_logs_user_log_unique', cols: '(user_id, log_id)' },
      { table: 'cayman_logs', oldCon: 'cayman_logs_log_id_key', newCon: 'cayman_logs_user_log_unique', cols: '(user_id, log_id)' },
      { table: 'inventory_items', oldCon: 'unique_item_name', newCon: 'inventory_items_user_item_unique', cols: '(user_id, item_name)' }
    ];

    for (const um of uniqueMigrations) {
      await client.query(`ALTER TABLE ${um.table} DROP CONSTRAINT IF EXISTS ${um.oldCon}`);
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${um.newCon}') THEN
            ALTER TABLE ${um.table} ADD CONSTRAINT ${um.newCon} UNIQUE ${um.cols};
          END IF;
        END $$;
      `);
    }

    // Verify post-migration row counts match pre-migration counts
    const postCounts = {};
    for (const tbl of DATA_TABLES) {
      const cnt = await client.query(`SELECT COUNT(*) FROM ${tbl}`);
      postCounts[tbl] = parseInt(cnt.rows[0].count, 10);
      if (postCounts[tbl] !== preCounts[tbl]) {
        throw new Error(`Row count mismatch on ${tbl}: before=${preCounts[tbl]}, after=${postCounts[tbl]}`);
      }
    }

    await client.query('COMMIT');
    console.log('📊 Post-migration row counts (100% preserved):', postCounts);
    console.log('✅ Multi-user UUID migration completed successfully!');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Migration failed (rolled back safely):', error);
    process.exitCode = 1;
  } finally {
    client.release();
    if (require.main === module) {
      await db.pool.end();
    }
  }
}

if (require.main === module) {
  runMigration();
}

module.exports = runMigration;
