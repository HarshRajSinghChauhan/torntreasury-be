const db = require('../config/db');

async function getMuggings({ userId, limit = 50, isIncoming = null }) {
  let queryText = `SELECT * FROM muggings WHERE user_id = $1`;
  const params = [userId];

  if (isIncoming !== null) {
    params.push(isIncoming);
    queryText += ` AND is_incoming = $${params.length}`;
  }

  queryText += ` ORDER BY timestamp DESC LIMIT $${params.length + 1}`;
  params.push(limit);

  const result = await db.query(queryText, params);
  return result.rows;
}

async function getMuggingsSummary(userId) {
  const result = await db.query(`
    SELECT
      COALESCE(SUM(CASE WHEN is_incoming = TRUE THEN amount ELSE 0 END), 0) AS total_lost,
      COALESCE(SUM(CASE WHEN is_incoming = FALSE THEN amount ELSE 0 END), 0) AS total_won,
      COUNT(CASE WHEN is_incoming = TRUE THEN 1 END) AS count_incoming,
      COUNT(CASE WHEN is_incoming = FALSE THEN 1 END) AS count_outgoing,
      COUNT(*) AS total_count
    FROM muggings
    WHERE user_id = $1
  `, [userId]);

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

async function insertMuggingsBatch(userId, muggingsList) {
  if (!muggingsList || muggingsList.length === 0) return 0;

  const res = await db.query(
    `INSERT INTO muggings (user_id, log_id, timestamp, is_incoming, target_id, target_name, amount, is_stealth)
     SELECT $1, * FROM UNNEST($2::varchar[], $3::bigint[], $4::boolean[], $5::int[], $6::varchar[], $7::numeric[], $8::boolean[])
     ON CONFLICT (user_id, log_id) DO NOTHING`,
    [
      userId,
      muggingsList.map((m) => String(m.log_id)),
      muggingsList.map((m) => parseInt(m.timestamp, 10) || 0),
      muggingsList.map((m) => Boolean(m.is_incoming)),
      muggingsList.map((m) => (m.target_id !== undefined && m.target_id !== null ? parseInt(m.target_id, 10) : null)),
      muggingsList.map((m) => String(m.target_name || 'Anonymous')),
      muggingsList.map((m) => parseFloat(m.amount) || 0),
      muggingsList.map((m) => Boolean(m.is_stealth))
    ]
  );

  return res.rowCount || 0;
}

module.exports = {
  getMuggings,
  getMuggingsSummary,
  insertMuggingsBatch
};
