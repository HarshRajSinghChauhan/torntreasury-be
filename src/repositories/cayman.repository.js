const db = require('../config/db');
const { buildPaginationMeta, DEFAULT_LIMIT } = require('../utils/pagination');

async function getCaymanLogs({ userId, page = 1, limit = DEFAULT_LIMIT } = {}) {
  const countRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM cayman_logs WHERE user_id = $1`,
    [userId]
  );
  const total = countRes.rows[0]?.total || 0;
  const pagination = buildPaginationMeta(total, page, limit);
  const safeOffset = (pagination.page - 1) * pagination.limit;

  const result = await db.query(
    `SELECT * FROM cayman_logs
     WHERE user_id = $1
     ORDER BY timestamp DESC, id DESC
     LIMIT $2 OFFSET $3`,
    [userId, pagination.limit, safeOffset]
  );

  return {
    rows: result.rows,
    pagination
  };
}

async function getCaymanSummary(userId) {
  const res = await db.query(`
    WITH totals AS (
      SELECT
        COALESCE(SUM(CASE WHEN action_type = 'deposit' THEN amount ELSE 0 END), 0) AS total_deposited,
        COALESCE(SUM(CASE WHEN action_type = 'withdrawal' THEN amount ELSE 0 END), 0) AS total_withdrawn
      FROM cayman_logs
      WHERE user_id = $1
    )
    SELECT
      t.total_deposited,
      t.total_withdrawn,
      (SELECT cayman_bank FROM asset_snapshots WHERE user_id = $1 ORDER BY timestamp DESC, id DESC LIMIT 1) AS snap_balance,
      (SELECT balance_after FROM cayman_logs WHERE user_id = $1 AND balance_after IS NOT NULL ORDER BY timestamp DESC, id DESC LIMIT 1) AS log_balance
    FROM totals t
  `, [userId]);

  const row = res.rows[0];
  const totalDeposited = parseFloat(row.total_deposited);
  const totalWithdrawn = parseFloat(row.total_withdrawn);

  let currentBalance = totalDeposited - totalWithdrawn;
  if (row.snap_balance !== null && row.snap_balance !== undefined) {
    currentBalance = parseFloat(row.snap_balance);
  } else if (row.log_balance !== null && row.log_balance !== undefined) {
    currentBalance = parseFloat(row.log_balance);
  }

  return {
    current_balance: currentBalance,
    total_deposited: totalDeposited,
    total_withdrawn: totalWithdrawn,
    net_cayman_flow: totalDeposited - totalWithdrawn
  };
}

async function insertCaymanLogsBatch(userId, logsList) {
  if (!logsList || logsList.length === 0) return 0;

  const res = await db.query(
    `INSERT INTO cayman_logs (user_id, log_id, timestamp, action_type, amount, balance_after)
     SELECT $1, * FROM UNNEST($2::varchar[], $3::bigint[], $4::varchar[], $5::numeric[], $6::numeric[])
     ON CONFLICT (user_id, log_id) DO NOTHING`,
    [
      userId,
      logsList.map((entry) => String(entry.log_id)),
      logsList.map((entry) => parseInt(entry.timestamp, 10) || 0),
      logsList.map((entry) => String(entry.action_type)),
      logsList.map((entry) => parseFloat(entry.amount) || 0),
      logsList.map((entry) => (entry.balance_after !== undefined && entry.balance_after !== null ? parseFloat(entry.balance_after) : null))
    ]
  );

  return res.rowCount || 0;
}

async function backfillFromArchivedLogs(userId) {
  const res = await db.query(`
    SELECT log_id, timestamp, log_code, title, data_payload
    FROM archived_logs
    WHERE user_id = $1
      AND (log_code IN (6010, 6011) OR LOWER(title) LIKE '%offshore bank%')
    ORDER BY timestamp ASC
  `, [userId]);

  const toInsert = [];
  for (const row of res.rows) {
    const logCode = parseInt(row.log_code, 10);
    const titleLower = (row.title || '').toLowerCase();
    const payload = row.data_payload || {};
    const balanceAfter = payload.balance !== undefined ? parseFloat(payload.balance) : null;

    if (logCode === 6010 || titleLower.includes('deposit')) {
      const amount = parseFloat(payload.deposited || payload.money_deposited || payload.amount || payload.money || 0);
      if (amount > 0) {
        toInsert.push({
          log_id: `cayman_${row.log_id}`,
          timestamp: row.timestamp,
          action_type: 'deposit',
          amount,
          balance_after: balanceAfter
        });
      }
    } else if (logCode === 6011 || titleLower.includes('withdraw')) {
      const amount = parseFloat(payload.withdrawn || payload.money_withdrawn || payload.amount || payload.money || 0);
      if (amount > 0) {
        toInsert.push({
          log_id: `cayman_${row.log_id}`,
          timestamp: row.timestamp,
          action_type: 'withdrawal',
          amount,
          balance_after: balanceAfter
        });
      }
    }
  }

  return await insertCaymanLogsBatch(userId, toInsert);
}

module.exports = {
  getCaymanLogs,
  getCaymanSummary,
  insertCaymanLogsBatch,
  backfillFromArchivedLogs
};
