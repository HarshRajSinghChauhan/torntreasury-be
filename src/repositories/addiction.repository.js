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
       faction_toleration_pct, merit_mitigation_pct,
       lifetime_rehabs, rehab_cost_discount_pct, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       company_name = EXCLUDED.company_name,
       company_type = EXCLUDED.company_type,
       company_job_points = EXCLUDED.company_job_points,
       faction_toleration_pct = EXCLUDED.faction_toleration_pct,
       merit_mitigation_pct = EXCLUDED.merit_mitigation_pct,
       lifetime_rehabs = EXCLUDED.lifetime_rehabs,
       rehab_cost_discount_pct = EXCLUDED.rehab_cost_discount_pct,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      userId,
      String(state.company_name || ''),
      parseInt(state.company_type, 10) || 0,
      parseInt(state.company_job_points, 10) || 0,
      parseFloat(state.faction_toleration_pct) || 0,
      parseFloat(state.merit_mitigation_pct) || 0,
      parseInt(state.lifetime_rehabs, 10) || 0,
      parseFloat(state.rehab_cost_discount_pct) || 0
    ]
  );
  return res.rows[0];
}

async function updateAddictionSettings(userId, settings = {}) {
  const existing = await getAddictionState(userId);
  const customMitigation = settings.custom_mitigation_pct !== undefined
    ? (settings.custom_mitigation_pct === null || settings.custom_mitigation_pct === ''
      ? null
      : Math.min(50, Math.max(0, parseFloat(settings.custom_mitigation_pct) || 0)))
    : (existing ? existing.custom_mitigation_pct : null);

  const plannedXan = settings.planned_xan_per_day !== undefined
    ? Math.min(3, Math.max(1, parseInt(settings.planned_xan_per_day, 10) || 2))
    : (existing?.planned_xan_per_day ?? 2);

  const thresholdAp = settings.rehab_threshold_ap !== undefined
    ? Math.min(300, Math.max(20, parseInt(settings.rehab_threshold_ap, 10) || 100))
    : (existing?.rehab_threshold_ap ?? 100);

  const res = await db.query(
    `INSERT INTO user_addiction_state (
       user_id, custom_mitigation_pct, planned_xan_per_day, rehab_threshold_ap, updated_at
     )
     VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       custom_mitigation_pct = EXCLUDED.custom_mitigation_pct,
       planned_xan_per_day = EXCLUDED.planned_xan_per_day,
       rehab_threshold_ap = EXCLUDED.rehab_threshold_ap,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [userId, customMitigation, plannedXan, thresholdAp]
  );
  return res.rows[0];
}

async function setCustomMitigation(userId, customPct) {
  return updateAddictionSettings(userId, { custom_mitigation_pct: customPct });
}

async function getAddictionLogs(userId) {
  const res = await db.query(
    `SELECT log_id, timestamp, log_code, category, title, data_payload, applied_mitigation_pct
     FROM archived_logs
     WHERE user_id = $1
       AND (
         category = 'Drugs'
         OR log_code IN (6005, 6504)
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
  updateAddictionSettings,
  setCustomMitigation,
  getAddictionLogs
};
