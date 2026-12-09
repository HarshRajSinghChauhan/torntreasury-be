const db = require('../config/db');

async function getArchivedLogs({ userId, limit = 50, category = null, offset = 0 }) {
  let queryText = `SELECT * FROM archived_logs WHERE user_id = $1`;
  const params = [userId];

  if (category) {
    params.push(category);
    queryText += ` AND category ILIKE $${params.length}`;
  }

  queryText += ` ORDER BY timestamp DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
  params.push(limit, offset);

  const result = await db.query(queryText, params);
  return result.rows;
}

async function insertArchivedLogsBatch(userId, logsList) {
  if (!logsList || logsList.length === 0) return 0;

  const res = await db.query(
    `INSERT INTO archived_logs (user_id, log_id, timestamp, log_code, category, title, data_payload, applied_mitigation_pct)
     SELECT $1, * FROM UNNEST($2::varchar[], $3::bigint[], $4::int[], $5::varchar[], $6::text[], $7::jsonb[], $8::numeric[])
     ON CONFLICT (user_id, log_id) DO NOTHING`,
    [
      userId,
      logsList.map((l) => String(l.log_id)),
      logsList.map((l) => parseInt(l.timestamp, 10) || 0),
      logsList.map((l) => parseInt(l.log_code, 10) || 0),
      logsList.map((l) => String(l.category || 'General')),
      logsList.map((l) => String(l.title || '')),
      logsList.map((l) => JSON.stringify(l.data_payload || {})),
      logsList.map((l) => (l.applied_mitigation_pct !== undefined && l.applied_mitigation_pct !== null ? l.applied_mitigation_pct : null))
    ]
  );

  return res.rowCount || 0;
}

async function getLatestLogTimestamp(userId) {
  const result = await db.query(
    `SELECT timestamp FROM archived_logs WHERE user_id = $1 ORDER BY timestamp DESC LIMIT 1`,
    [userId]
  );
  return result.rows[0]?.timestamp || null;
}

module.exports = {
  getArchivedLogs,
  insertArchivedLogsBatch,
  getLatestLogTimestamp
};
