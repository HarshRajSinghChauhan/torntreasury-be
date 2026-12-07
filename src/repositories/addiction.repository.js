const db = require('../config/db');

async function getAddictionState(userId) {
  const res = await db.query(
    `SELECT * FROM user_addiction_state WHERE user_id = $1 LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function upsertAddictionState(userId, state) {
  const res = await db.query(
    `INSERT INTO user_addiction_state (
       user_id, company_name, company_type, company_job_points,
       faction_toleration_pct, merit_mitigation_pct, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       company_name = EXCLUDED.company_name,
       company_type = EXCLUDED.company_type,
       company_job_points = EXCLUDED.company_job_points,
       faction_toleration_pct = EXCLUDED.faction_toleration_pct,
       merit_mitigation_pct = EXCLUDED.merit_mitigation_pct,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      userId,
      String(state.company_name || ''),
      parseInt(state.company_type, 10) || 0,
      parseInt(state.company_job_points, 10) || 0,
      parseFloat(state.faction_toleration_pct) || 0,
      parseFloat(state.merit_mitigation_pct) || 0
    ]
  );
  return res.rows[0];
}

async function setCustomMitigation(userId, customPct) {
  const val = customPct === null || customPct === undefined || customPct === ''
    ? null
    : Math.min(50, Math.max(0, parseFloat(customPct) || 0));

  const res = await db.query(
    `INSERT INTO user_addiction_state (user_id, custom_mitigation_pct, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       custom_mitigation_pct = EXCLUDED.custom_mitigation_pct,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [userId, val]
  );
  return res.rows[0];
}

async function getAddictionLogs(userId) {
  const res = await db.query(
    `SELECT log_id, timestamp, log_code, category, title, data_payload
     FROM archived_logs
     WHERE user_id = $1
       AND (
         category = 'Drugs'
         OR log_code = 6504
         OR LOWER(title) LIKE '%rehab%'
         OR LOWER(title) LIKE '%addiction%'
       )
     ORDER BY timestamp ASC, id ASC`,
    [userId]
  );
  return res.rows;
}

module.exports = {
  getAddictionState,
  upsertAddictionState,
  setCustomMitigation,
  getAddictionLogs
};
