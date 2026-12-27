const db = require('../config/db');
const { buildPaginationMeta, DEFAULT_LIMIT } = require('../utils/pagination');

async function getVaultLogs({ userId, page = 1, limit = DEFAULT_LIMIT }) {
  const countRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM faction_vault_logs WHERE user_id = $1`,
    [userId]
  );
  const total = countRes.rows[0]?.total || 0;
  const pagination = buildPaginationMeta(total, page, limit);
  const safeOffset = (pagination.page - 1) * pagination.limit;

  const result = await db.query(
    `SELECT * FROM faction_vault_logs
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

async function getVaultSummary(userId) {
  const res = await db.query(`
    WITH totals AS (
      SELECT
        COALESCE(SUM(CASE WHEN action_type = 'deposit' THEN amount ELSE 0 END), 0) AS total_deposited,
        COALESCE(SUM(CASE WHEN action_type = 'withdrawal' THEN amount ELSE 0 END), 0) AS total_withdrawn
      FROM faction_vault_logs
      WHERE user_id = $1
    ),
    anchor AS (
      SELECT id, balance_after, timestamp
      FROM faction_vault_logs
      WHERE user_id = $1 AND balance_after IS NOT NULL
      ORDER BY timestamp DESC, id DESC
      LIMIT 1
    ),
    post_anchor AS (
      SELECT
        COALESCE(SUM(CASE WHEN f.action_type = 'deposit' THEN f.amount ELSE 0 END), 0) AS post_deposits,
        COALESCE(SUM(CASE WHEN f.action_type = 'withdrawal' THEN f.amount ELSE 0 END), 0) AS post_withdrawals
      FROM faction_vault_logs f
      CROSS JOIN anchor a
      WHERE f.user_id = $1
        AND (f.timestamp > a.timestamp OR (f.timestamp = a.timestamp AND f.id > a.id))
    )
    SELECT
      t.total_deposited,
      t.total_withdrawn,
      (SELECT balance_after FROM anchor) AS anchor_balance,
      COALESCE((SELECT post_deposits FROM post_anchor), 0) AS post_deposits,
      COALESCE((SELECT post_withdrawals FROM post_anchor), 0) AS post_withdrawals
    FROM totals t
  `, [userId]);

  const row = res.rows[0];
  const totalDeposited = parseFloat(row.total_deposited);
  const totalWithdrawn = parseFloat(row.total_withdrawn);
  const currentBalance = row.anchor_balance !== null
    ? parseFloat(row.anchor_balance) + parseFloat(row.post_deposits) - parseFloat(row.post_withdrawals)
    : totalDeposited - totalWithdrawn;

  return {
    current_balance: currentBalance,
    total_deposited: totalDeposited,
    total_withdrawn: totalWithdrawn,
    net_vault_flow: totalDeposited - totalWithdrawn
  };
}

async function setVaultBalance(userId, newBalance) {
  const numBalance = parseFloat(newBalance);
  if (isNaN(numBalance)) throw new Error('Invalid vault balance value');

  const latestRow = await db.query(
    `SELECT id, timestamp FROM faction_vault_logs WHERE user_id = $1 ORDER BY timestamp DESC, id DESC LIMIT 1`,
    [userId]
  );

  if (latestRow.rows.length > 0) {
    await db.query(
      `UPDATE faction_vault_logs SET balance_after = $1 WHERE id = $2 AND user_id = $3`,
      [numBalance, latestRow.rows[0].id, userId]
    );
  } else {
    const now = Math.floor(Date.now() / 1000);
    await db.query(
      `INSERT INTO faction_vault_logs (user_id, log_id, timestamp, action_type, amount, balance_after)
       VALUES ($1, 'vault_anchor_manual', $2, 'deposit', $3, $3)`,
      [userId, now, numBalance]
    );
  }

  return await getVaultSummary(userId);
}

async function insertVaultLogsBatch(userId, logsList) {
  if (!logsList || logsList.length === 0) return 0;

  const res = await db.query(
    `INSERT INTO faction_vault_logs (user_id, log_id, timestamp, action_type, amount, balance_after)
     SELECT $1, * FROM UNNEST($2::varchar[], $3::bigint[], $4::varchar[], $5::numeric[], $6::numeric[])
     ON CONFLICT (user_id, log_id) DO NOTHING`,
    [
      userId,
      logsList.map((v) => String(v.log_id)),
      logsList.map((v) => parseInt(v.timestamp, 10) || 0),
      logsList.map((v) => String(v.action_type)),
      logsList.map((v) => parseFloat(v.amount) || 0),
      logsList.map((v) => (v.balance_after !== undefined && v.balance_after !== null ? parseFloat(v.balance_after) : null))
    ]
  );

  return res.rowCount || 0;
}

module.exports = {
  getVaultLogs,
  getVaultSummary,
  setVaultBalance,
  insertVaultLogsBatch
};
