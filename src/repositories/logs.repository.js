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
  let insertedCount = 0;

  for (const log of logsList) {
    const res = await db.query(
      `INSERT INTO archived_logs (user_id, log_id, timestamp, log_code, category, title, data_payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, log_id) DO NOTHING`,
      [userId, log.log_id, log.timestamp, log.log_code, log.category, log.title, JSON.stringify(log.data_payload || {})]
    );
    if (res.rowCount > 0) insertedCount++;
  }

  return insertedCount;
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
