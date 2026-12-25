const db = require('../config/db');
const { buildPaginationMeta, DEFAULT_LIMIT } = require('../utils/pagination');

async function getArchivedLogs({ userId, limit = DEFAULT_LIMIT, category = null, search = null, page = 1, offset = 0 }) {
  const whereClauses = ['user_id = $1'];
  const params = [userId];

  const cleanCategory = category && String(category).toLowerCase() !== 'all' ? String(category).trim() : null;
  if (cleanCategory) {
    params.push(cleanCategory);
    whereClauses.push(`LOWER(COALESCE(NULLIF(category, ''), 'General')) = LOWER($${params.length})`);
  }

  const cleanSearch = search ? String(search).trim() : '';
  if (cleanSearch) {
    params.push(`%${cleanSearch}%`);
    whereClauses.push(`(title ILIKE $${params.length} OR category ILIKE $${params.length})`);
  }

  const whereSql = whereClauses.join(' AND ');

  const [countRes, categoriesRes] = await Promise.all([
    db.query(`SELECT COUNT(*)::int AS total FROM archived_logs WHERE ${whereSql}`, params),
    db.query(
      `SELECT DISTINCT COALESCE(NULLIF(category, ''), 'General') AS category
       FROM archived_logs
       WHERE user_id = $1
       ORDER BY category ASC`,
      [userId]
    )
  ]);

  const total = countRes.rows[0]?.total || 0;
  const pagination = buildPaginationMeta(total, page || Math.floor(offset / limit) + 1, limit);
  const safeOffset = (pagination.page - 1) * pagination.limit;

  const dataRes = await db.query(
    `SELECT * FROM archived_logs
     WHERE ${whereSql}
     ORDER BY timestamp DESC, id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pagination.limit, safeOffset]
  );

  return {
    logs: dataRes.rows,
    categories: categoriesRes.rows.map((r) => r.category),
    pagination
  };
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
