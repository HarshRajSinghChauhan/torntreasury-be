const db = require('../config/db');

let ensureTablesPromise = null;

async function ensureBudgetTables() {
  if (!ensureTablesPromise) {
    ensureTablesPromise = db.query(`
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

      ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS weekly_income_goal NUMERIC(16, 2) NOT NULL DEFAULT 0;
      ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS vault_emergency_target NUMERIC(16, 2) NOT NULL DEFAULT 0;
      ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS travel_accounting_mode VARCHAR(20) NOT NULL DEFAULT 'net_profit';
      ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS week_end_day INT;
      ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS weekly_flights_goal INT NOT NULL DEFAULT 0;
      ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS flights_goal_country_id INT;
      ALTER TABLE user_budget_settings ADD COLUMN IF NOT EXISTS planned_travel_stock_cost NUMERIC(16, 2) NOT NULL DEFAULT 0;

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
    `).catch((err) => {
      ensureTablesPromise = null;
      throw err;
    });
  }
  return ensureTablesPromise;
}

const VALID_CYCLE_MODES = new Set(['calendar_week', 'bank_cycle']);
const VALID_TERMS = new Set(['auto', '1w', '2w', '1m', '2m', '3m']);
const VALID_TRAVEL_MODES = new Set(['net_profit', 'gross']);
const VALID_CATEGORIES = new Set(['drug', 'candy', 'alcohol', 'medical', 'travel', 'operating', 'item', 'other']);

async function getSettings(userId) {
  await ensureBudgetTables();
  const res = await db.query(
    `SELECT * FROM user_budget_settings WHERE user_id = $1 LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function upsertSettings(userId, patch = {}) {
  await ensureBudgetTables();
  const existing = await getSettings(userId);

  const weeklySavingsGoal = patch.weekly_savings_goal !== undefined
    ? Math.max(0, parseFloat(patch.weekly_savings_goal) || 0)
    : parseFloat(existing?.weekly_savings_goal ?? 5000000);

  const vaultEmergencyTarget = patch.vault_emergency_target !== undefined
    ? Math.max(0, parseFloat(patch.vault_emergency_target) || 0)
    : parseFloat(existing?.vault_emergency_target ?? 0);

  const prevMode = existing?.travel_accounting_mode || 'net_profit';
  const travelAccountingMode = patch.travel_accounting_mode !== undefined && VALID_TRAVEL_MODES.has(patch.travel_accounting_mode)
    ? patch.travel_accounting_mode
    : prevMode;

  const plannedTravelStockCost = patch.planned_travel_stock_cost !== undefined
    ? Math.max(0, parseFloat(patch.planned_travel_stock_cost) || 0)
    : Math.max(0, parseFloat(existing?.planned_travel_stock_cost ?? 0) || 0);

  let weeklyIncomeGoal = patch.weekly_income_goal !== undefined
    ? Math.max(0, parseFloat(patch.weekly_income_goal) || 0)
    : parseFloat(existing?.weekly_income_goal ?? 0);

  let weeklyExpenseBudget = patch.weekly_expense_budget !== undefined
    ? Math.max(0, parseFloat(patch.weekly_expense_budget) || 0)
    : parseFloat(existing?.weekly_expense_budget ?? 0);

  // Keep X & E aligned when switching between Net Travel Profit and Gross Cash Flow modes
  if (prevMode !== travelAccountingMode && plannedTravelStockCost > 0) {
    const delta = travelAccountingMode === 'gross' ? plannedTravelStockCost : -plannedTravelStockCost;
    if (patch.weekly_income_goal === undefined && weeklyIncomeGoal > 0) {
      weeklyIncomeGoal = Math.max(0, weeklyIncomeGoal + delta);
    }
    if (patch.weekly_expense_budget === undefined && weeklyExpenseBudget > 0) {
      weeklyExpenseBudget = Math.max(0, weeklyExpenseBudget + delta);
    }
  }

  let weekEndDay;
  if (patch.week_end_day !== undefined) {
    if (patch.week_end_day === null || patch.week_end_day === '' || patch.week_end_day === 'auto') {
      weekEndDay = null;
    } else {
      const parsed = parseInt(patch.week_end_day, 10);
      weekEndDay = (!isNaN(parsed) && parsed >= 0 && parsed <= 6) ? parsed : null;
    }
  } else {
    weekEndDay = (existing?.week_end_day !== null && existing?.week_end_day !== undefined)
      ? parseInt(existing.week_end_day, 10)
      : null;
  }

  const weeklyFlightsGoal = patch.weekly_flights_goal !== undefined
    ? Math.max(0, Math.min(200, parseInt(patch.weekly_flights_goal, 10) || 0))
    : Math.max(0, parseInt(existing?.weekly_flights_goal || 0, 10) || 0);

  let flightsGoalCountryId;
  if (patch.flights_goal_country_id !== undefined) {
    if (patch.flights_goal_country_id === null || patch.flights_goal_country_id === '' || patch.flights_goal_country_id === 'all' || Number(patch.flights_goal_country_id) === 0) {
      flightsGoalCountryId = null;
    } else {
      const parsed = parseInt(patch.flights_goal_country_id, 10);
      flightsGoalCountryId = (!isNaN(parsed) && parsed >= 2 && parsed <= 12) ? parsed : null;
    }
  } else {
    flightsGoalCountryId = (existing?.flights_goal_country_id !== null && existing?.flights_goal_country_id !== undefined)
      ? parseInt(existing.flights_goal_country_id, 10)
      : null;
  }

  const autoRenew = patch.auto_renew !== undefined
    ? Boolean(patch.auto_renew)
    : (existing ? Boolean(existing.auto_renew) : true);

  const cycleMode = patch.cycle_mode !== undefined && VALID_CYCLE_MODES.has(patch.cycle_mode)
    ? patch.cycle_mode
    : (existing?.cycle_mode || 'calendar_week');

  const includeTravelCosts = patch.include_travel_costs_in_expense !== undefined
    ? Boolean(patch.include_travel_costs_in_expense)
    : (travelAccountingMode === 'gross');

  const bankTermPreference = patch.bank_term_preference !== undefined && VALID_TERMS.has(patch.bank_term_preference)
    ? patch.bank_term_preference
    : (existing?.bank_term_preference || 'auto');

  const weeklyReinvestOverride = patch.weekly_reinvest_override !== undefined
    ? (patch.weekly_reinvest_override === null || patch.weekly_reinvest_override === ''
      ? null
      : Math.max(0, parseFloat(patch.weekly_reinvest_override) || 0))
    : (existing?.weekly_reinvest_override !== null && existing?.weekly_reinvest_override !== undefined
      ? parseFloat(existing.weekly_reinvest_override)
      : null);

  const res = await db.query(
    `INSERT INTO user_budget_settings (
       user_id, weekly_savings_goal, weekly_income_goal, weekly_expense_budget,
       vault_emergency_target, travel_accounting_mode, week_end_day,
       weekly_flights_goal, flights_goal_country_id, planned_travel_stock_cost, auto_renew,
       cycle_mode, include_travel_costs_in_expense, bank_term_preference,
       weekly_reinvest_override, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       weekly_savings_goal = EXCLUDED.weekly_savings_goal,
       weekly_income_goal = EXCLUDED.weekly_income_goal,
       weekly_expense_budget = EXCLUDED.weekly_expense_budget,
       vault_emergency_target = EXCLUDED.vault_emergency_target,
       travel_accounting_mode = EXCLUDED.travel_accounting_mode,
       week_end_day = EXCLUDED.week_end_day,
       weekly_flights_goal = EXCLUDED.weekly_flights_goal,
       flights_goal_country_id = EXCLUDED.flights_goal_country_id,
       planned_travel_stock_cost = EXCLUDED.planned_travel_stock_cost,
       auto_renew = EXCLUDED.auto_renew,
       cycle_mode = EXCLUDED.cycle_mode,
       include_travel_costs_in_expense = EXCLUDED.include_travel_costs_in_expense,
       bank_term_preference = EXCLUDED.bank_term_preference,
       weekly_reinvest_override = EXCLUDED.weekly_reinvest_override,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      userId,
      weeklySavingsGoal,
      weeklyIncomeGoal,
      weeklyExpenseBudget,
      vaultEmergencyTarget,
      travelAccountingMode,
      weekEndDay,
      weeklyFlightsGoal,
      flightsGoalCountryId,
      plannedTravelStockCost,
      autoRenew,
      cycleMode,
      includeTravelCosts,
      bankTermPreference,
      weeklyReinvestOverride
    ]
  );
  return res.rows[0];
}

async function upsertBankRateMeta(userId, meta = {}) {
  await ensureBudgetTables();
  const existing = await getSettings(userId);

  const bankBaseRates = (meta.bank_base_rates && Object.keys(meta.bank_base_rates).length > 0)
    ? meta.bank_base_rates
    : (existing?.bank_base_rates || {});

  const bankMerits = meta.bank_merits !== undefined
    ? Math.min(10, Math.max(0, parseInt(meta.bank_merits, 10) || 0))
    : parseInt(existing?.bank_merits || 0, 10);

  const hasTciStock = meta.has_tci_stock !== undefined && meta.has_tci_stock !== null
    ? Boolean(meta.has_tci_stock)
    : Boolean(existing?.has_tci_stock);

  const bankCap = meta.bank_cap !== undefined && meta.bank_cap !== null
    ? Math.max(2000000000, parseFloat(meta.bank_cap) || 2000000000)
    : parseFloat(existing?.bank_cap || 2000000000);

  const updateTimestamp = Boolean(meta.rates_refreshed);

  const res = await db.query(
    `INSERT INTO user_budget_settings (
       user_id, bank_base_rates, bank_merits, has_tci_stock, bank_cap, bank_rates_updated_at, updated_at
     )
     VALUES ($1, $2::jsonb, $3, $4, $5, CASE WHEN $6 THEN CURRENT_TIMESTAMP ELSE NULL END, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       bank_base_rates = EXCLUDED.bank_base_rates,
       bank_merits = EXCLUDED.bank_merits,
       has_tci_stock = EXCLUDED.has_tci_stock,
       bank_cap = EXCLUDED.bank_cap,
       bank_rates_updated_at = CASE WHEN $6 THEN CURRENT_TIMESTAMP ELSE user_budget_settings.bank_rates_updated_at END,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      userId,
      JSON.stringify(bankBaseRates),
      bankMerits,
      hasTciStock,
      bankCap,
      updateTimestamp
    ]
  );
  return res.rows[0];
}

async function isBankRatesStale(userId, maxAgeHours = 6) {
  await ensureBudgetTables();
  const row = await getSettings(userId);
  if (!row || !row.bank_rates_updated_at) return true;
  const rates = row.bank_base_rates || {};
  if (!rates['1w'] && !rates['2w'] && !rates['1m']) return true;
  const ageMs = Date.now() - new Date(row.bank_rates_updated_at).getTime();
  return ageMs > maxAgeHours * 3600 * 1000;
}

async function getBudgetItems(userId) {
  await ensureBudgetTables();
  const res = await db.query(
    `SELECT * FROM user_budget_items
     WHERE user_id = $1 AND is_active = TRUE
     ORDER BY sort_order ASC, id ASC`,
    [userId]
  );
  return res.rows;
}

async function createBudgetItem(userId, item) {
  await ensureBudgetTables();
  const label = String(item.label || '').trim().slice(0, 120);
  if (!label) throw new Error('Item label is required');

  const category = VALID_CATEGORIES.has(item.category) ? item.category : 'item';
  const itemId = item.item_id ? parseInt(item.item_id, 10) || null : null;
  const plannedQty = Math.max(1, parseInt(item.planned_qty, 10) || 1);
  const unitPrice = Math.max(0, parseFloat(item.unit_price) || 0);
  const rawWeekly = item.weekly_budget !== undefined && item.weekly_budget !== '' && item.weekly_budget !== null
    ? Math.max(0, parseFloat(item.weekly_budget) || 0)
    : plannedQty * unitPrice;
  const weeklyBudget = rawWeekly > 0 ? rawWeekly : plannedQty * unitPrice;

  const sortRes = await db.query(
    `SELECT COALESCE(MAX(sort_order), 0)::int AS max_sort FROM user_budget_items WHERE user_id = $1`,
    [userId]
  );
  const sortOrder = (sortRes.rows[0]?.max_sort || 0) + 1;

  const res = await db.query(
    `INSERT INTO user_budget_items (
       user_id, label, category, item_id, planned_qty, unit_price, weekly_budget, sort_order, is_active, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, CURRENT_TIMESTAMP)
     RETURNING *`,
    [userId, label, category, itemId, plannedQty, unitPrice, weeklyBudget, sortOrder]
  );
  return res.rows[0];
}

async function updateBudgetItem(userId, id, patch) {
  await ensureBudgetTables();
  const existingRes = await db.query(
    `SELECT * FROM user_budget_items WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [id, userId]
  );
  const existing = existingRes.rows[0];
  if (!existing) return null;

  const label = patch.label !== undefined
    ? String(patch.label || '').trim().slice(0, 120) || existing.label
    : existing.label;
  const category = patch.category !== undefined && VALID_CATEGORIES.has(patch.category)
    ? patch.category
    : existing.category;
  const itemId = patch.item_id !== undefined
    ? (patch.item_id ? parseInt(patch.item_id, 10) || null : null)
    : existing.item_id;
  const plannedQty = patch.planned_qty !== undefined
    ? Math.max(1, parseInt(patch.planned_qty, 10) || 1)
    : parseInt(existing.planned_qty, 10);
  const unitPrice = patch.unit_price !== undefined
    ? Math.max(0, parseFloat(patch.unit_price) || 0)
    : parseFloat(existing.unit_price);

  let weeklyBudget;
  if (patch.weekly_budget !== undefined && patch.weekly_budget !== '' && patch.weekly_budget !== null) {
    weeklyBudget = Math.max(0, parseFloat(patch.weekly_budget) || 0);
  } else if (patch.planned_qty !== undefined || patch.unit_price !== undefined) {
    weeklyBudget = plannedQty * unitPrice;
  } else {
    weeklyBudget = parseFloat(existing.weekly_budget);
  }

  const res = await db.query(
    `UPDATE user_budget_items
     SET label = $1, category = $2, item_id = $3, planned_qty = $4,
         unit_price = $5, weekly_budget = $6, updated_at = CURRENT_TIMESTAMP
     WHERE id = $7 AND user_id = $8
     RETURNING *`,
    [label, category, itemId, plannedQty, unitPrice, weeklyBudget, id, userId]
  );
  return res.rows[0];
}

async function deleteBudgetItem(userId, id) {
  await ensureBudgetTables();
  const res = await db.query(
    `DELETE FROM user_budget_items WHERE id = $1 AND user_id = $2 RETURNING id`,
    [id, userId]
  );
  return res.rowCount > 0;
}

async function getBankSnapshotHistory(userId, sinceTimestamp = 0) {
  const res = await db.query(
    `SELECT timestamp, city_bank
     FROM asset_snapshots
     WHERE user_id = $1 AND timestamp >= $2
     ORDER BY timestamp ASC`,
    [userId, sinceTimestamp]
  );
  return res.rows;
}

async function getBudgetLogsSince(userId, sinceTimestamp) {
  const res = await db.query(
    `SELECT log_id, timestamp, log_code, category, title, data_payload
     FROM archived_logs
     WHERE user_id = $1
       AND timestamp >= $2
       AND (
         log_code IN (
           4201, 1112, 1225, 4200, 4500, 5010, 5920, 6000, 6001, 5320, 5970, 6005,
           1113, 4210, 5450, 5451,
           6220, 6221, 9015, 6774, 6795, 6712, 5371, 8155, 8156,
           4440, 4441, 4444, 4445
         )
         OR LOWER(category) = 'trades'
         OR LOWER(title) LIKE '%market sell%'
         OR LOWER(title) LIKE '%bazaar sell%'
         OR LOWER(title) LIKE '%abroad buy%'
         OR LOWER(title) LIKE '%market buy%'
         OR LOWER(title) LIKE '%bazaar buy%'
       )
     ORDER BY timestamp ASC`,
    [userId, sinceTimestamp]
  );
  return res.rows;
}

async function getVaultLogsSince(userId, sinceTimestamp = 0) {
  const res = await db.query(
    `SELECT log_id, timestamp, action_type, amount, balance_after
     FROM faction_vault_logs
     WHERE user_id = $1 AND timestamp >= $2
     ORDER BY timestamp ASC`,
    [userId, sinceTimestamp]
  );
  return res.rows;
}

module.exports = {
  ensureBudgetTables,
  getSettings,
  upsertSettings,
  upsertBankRateMeta,
  isBankRatesStale,
  getBudgetItems,
  createBudgetItem,
  updateBudgetItem,
  deleteBudgetItem,
  getBankSnapshotHistory,
  getBudgetLogsSince,
  getVaultLogsSince
};
