const db = require('../config/db');

async function getArchivedLogs({ limit = 50, category = null, offset = 0 }) {
  let queryText = `SELECT * FROM archived_logs`;
  const params = [];

  if (category) {
    params.push(category);
    queryText += ` WHERE category ILIKE $${params.length}`;
  }

  queryText += ` ORDER BY timestamp DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
  params.push(limit, offset);

  const result = await db.query(queryText, params);
  return result.rows;
}

async function insertArchivedLogsBatch(logsList) {
  if (!logsList || logsList.length === 0) return 0;
  let insertedCount = 0;

  for (const log of logsList) {
    const res = await db.query(
      `INSERT INTO archived_logs (log_id, timestamp, log_code, category, title, data_payload)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (log_id) DO NOTHING`,
      [log.log_id, log.timestamp, log.log_code, log.category, log.title, JSON.stringify(log.data_payload || {})]
    );
    if (res.rowCount > 0) insertedCount++;
  }

  return insertedCount;
}

async function getLatestLogTimestamp() {
  const result = await db.query(
    `SELECT timestamp FROM archived_logs ORDER BY timestamp DESC LIMIT 1`
  );
  return result.rows[0]?.timestamp || null;
}

module.exports = {
  getArchivedLogs,
  insertArchivedLogsBatch,
  getLatestLogTimestamp
};
