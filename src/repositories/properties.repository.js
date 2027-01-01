const db = require('../config/db');

let ensureTablesPromise = null;

async function ensurePropertyTables() {
  if (!ensureTablesPromise) {
    ensureTablesPromise = db.query(`
      CREATE TABLE IF NOT EXISTS torn_property_catalog (
        property_type INT PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        cost NUMERIC(16, 2) NOT NULL DEFAULT 0,
        happy INT NOT NULL DEFAULT 0,
        base_upkeep NUMERIC(16, 2) NOT NULL DEFAULT 0,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS user_properties_state (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        active_property_id INT,
        active_property_name VARCHAR(120),
        unpaid_fees NUMERIC(16, 2) NOT NULL DEFAULT 0,
        loan_balance NUMERIC(16, 2),
        properties_payload JSONB NOT NULL DEFAULT '[]'::jsonb,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE user_properties_state ADD COLUMN IF NOT EXISTS loan_balance NUMERIC(16, 2);
    `).catch((err) => {
      ensureTablesPromise = null;
      throw err;
    });
  }
  return ensureTablesPromise;
}

async function getPropertyCatalogMap() {
  await ensurePropertyTables();
  const res = await db.query(
    `SELECT property_type, name, cost, happy, base_upkeep, updated_at FROM torn_property_catalog ORDER BY property_type ASC`
  );
  const map = {};
  for (const row of res.rows) {
    map[row.property_type] = {
      property_type: row.property_type,
      name: row.name,
      cost: parseFloat(row.cost) || 0,
      happy: parseInt(row.happy, 10) || 0,
      base_upkeep: parseFloat(row.base_upkeep) || 0,
      updated_at: row.updated_at
    };
  }
  return map;
}

async function isPropertyCatalogStale(maxAgeHours = 168) {
  await ensurePropertyTables();
  const res = await db.query(
    `SELECT COUNT(*)::int AS cnt, MAX(updated_at) AS latest FROM torn_property_catalog`
  );
  const cnt = res.rows[0]?.cnt || 0;
  const latest = res.rows[0]?.latest;
  if (cnt === 0 || !latest) return true;
  const ageMs = Date.now() - new Date(latest).getTime();
  return ageMs > maxAgeHours * 3600 * 1000;
}

async function upsertPropertyCatalog(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  await ensurePropertyTables();

  const res = await db.query(
    `INSERT INTO torn_property_catalog (property_type, name, cost, happy, base_upkeep, updated_at)
     SELECT *, CURRENT_TIMESTAMP FROM UNNEST($1::int[], $2::varchar[], $3::numeric[], $4::int[], $5::numeric[])
     ON CONFLICT (property_type) DO UPDATE SET
       name = EXCLUDED.name,
       cost = EXCLUDED.cost,
       happy = EXCLUDED.happy,
       base_upkeep = EXCLUDED.base_upkeep,
       updated_at = CURRENT_TIMESTAMP`,
    [
      entries.map((e) => parseInt(e.property_type, 10) || 0),
      entries.map((e) => String(e.name || '')),
      entries.map((e) => parseFloat(e.cost) || 0),
      entries.map((e) => parseInt(e.happy, 10) || 0),
      entries.map((e) => parseFloat(e.base_upkeep) || 0)
    ]
  );
  return res.rowCount || 0;
}

async function getUserPropertiesState(userId) {
  await ensurePropertyTables();
  const res = await db.query(
    `SELECT user_id, active_property_id, active_property_name, unpaid_fees, loan_balance, properties_payload, updated_at
     FROM user_properties_state
     WHERE user_id = $1
     LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function upsertUserPropertiesState(userId, state) {
  await ensurePropertyTables();
  const hasLoanBalance = state.loan_balance !== undefined && state.loan_balance !== null;
  const loanBalanceValue = hasLoanBalance ? (Math.max(0, parseFloat(state.loan_balance) || 0)) : null;

  const res = await db.query(
    `INSERT INTO user_properties_state (
       user_id, active_property_id, active_property_name, unpaid_fees, loan_balance, properties_payload, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       active_property_id = EXCLUDED.active_property_id,
       active_property_name = EXCLUDED.active_property_name,
       unpaid_fees = EXCLUDED.unpaid_fees,
       loan_balance = COALESCE(EXCLUDED.loan_balance, user_properties_state.loan_balance),
       properties_payload = EXCLUDED.properties_payload,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      userId,
      state.active_property_id ? parseInt(state.active_property_id, 10) : null,
      state.active_property_name ? String(state.active_property_name) : null,
      parseFloat(state.unpaid_fees) || 0,
      loanBalanceValue,
      JSON.stringify(state.properties_payload || [])
    ]
  );
  return res.rows[0];
}

async function getPropertyLogs(userId) {
  const res = await db.query(
    `SELECT log_id, timestamp, log_code, category, title, data_payload
     FROM archived_logs
     WHERE user_id = $1
       AND (
         category = 'Property'
         OR log_code IN (5910, 5920, 5930, 5931, 5936)
         OR LOWER(title) LIKE '%property upkeep%'
         OR LOWER(title) LIKE '%property move%'
       )
     ORDER BY timestamp DESC, id DESC`,
    [userId]
  );
  return res.rows;
}

async function getLoanLogs(userId) {
  const res = await db.query(
    `SELECT log_id, timestamp, log_code, category, title, data_payload
     FROM archived_logs
     WHERE user_id = $1
       AND (
         LOWER(category) = 'loan'
         OR (LOWER(title) LIKE 'loan %' AND LOWER(title) NOT LIKE '%faction%')
       )
     ORDER BY timestamp DESC, log_code DESC, id DESC`,
    [userId]
  );
  return res.rows;
}

module.exports = {
  ensurePropertyTables,
  getPropertyCatalogMap,
  isPropertyCatalogStale,
  upsertPropertyCatalog,
  getUserPropertiesState,
  upsertUserPropertiesState,
  getPropertyLogs,
  getLoanLogs
};
