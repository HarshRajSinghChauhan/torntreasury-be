const db = require('../config/db');

async function getMuggings({ limit = 50, isIncoming = null }) {
  let queryText = `SELECT * FROM muggings`;
  const params = [];

  if (isIncoming !== null) {
    params.push(isIncoming);
    queryText += ` WHERE is_incoming = $${params.length}`;
  }

  queryText += ` ORDER BY timestamp DESC LIMIT $${params.length + 1}`;
  params.push(limit);

  const result = await db.query(queryText, params);
  return result.rows;
}

async function getMuggingsSummary() {
  const result = await db.query(`
    SELECT
      COALESCE(SUM(CASE WHEN is_incoming = TRUE THEN amount ELSE 0 END), 0) AS total_lost,
      COALESCE(SUM(CASE WHEN is_incoming = FALSE THEN amount ELSE 0 END), 0) AS total_won,
      COUNT(CASE WHEN is_incoming = TRUE THEN 1 END) AS count_incoming,
      COUNT(CASE WHEN is_incoming = FALSE THEN 1 END) AS count_outgoing,
      COUNT(*) AS total_count
    FROM muggings
  `);

  const row = result.rows[0];
  const totalLost = parseFloat(row.total_lost);
  const totalWon = parseFloat(row.total_won);
  const netPL = totalWon - totalLost;

  return {
    total_lost: totalLost,
    total_won: totalWon,
    net_pl: netPL,
    count_incoming: parseInt(row.count_incoming, 10),
    count_outgoing: parseInt(row.count_outgoing, 10),
    total_count: parseInt(row.total_count, 10)
  };
}

async function insertMuggingsBatch(muggingsList) {
  if (!muggingsList || muggingsList.length === 0) return 0;
  let insertedCount = 0;

  for (const m of muggingsList) {
    const res = await db.query(
      `INSERT INTO muggings (log_id, timestamp, is_incoming, target_id, target_name, amount, is_stealth)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (log_id) DO NOTHING`,
      [m.log_id, m.timestamp, m.is_incoming, m.target_id || null, m.target_name || 'Anonymous', m.amount, m.is_stealth || false]
    );
    if (res.rowCount > 0) insertedCount++;
  }

  return insertedCount;
}

module.exports = {
  getMuggings,
  getMuggingsSummary,
  insertMuggingsBatch
};
