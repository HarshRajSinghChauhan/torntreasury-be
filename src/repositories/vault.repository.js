const db = require('../config/db');

async function getVaultLogs({ userId, limit = 50 }) {
  const result = await db.query(
    `SELECT * FROM faction_vault_logs WHERE user_id = $1 ORDER BY timestamp DESC LIMIT $2`,
    [userId, limit]
  );
  return result.rows;
}

async function getVaultSummary(userId) {
  const totals = await db.query(`
    SELECT
      COALESCE(SUM(CASE WHEN action_type = 'deposit' THEN amount ELSE 0 END), 0) AS total_deposited,
      COALESCE(SUM(CASE WHEN action_type = 'withdrawal' THEN amount ELSE 0 END), 0) AS total_withdrawn
    FROM faction_vault_logs
    WHERE user_id = $1
  `, [userId]);

  const totalDeposited = parseFloat(totals.rows[0].total_deposited);
  const totalWithdrawn = parseFloat(totals.rows[0].total_withdrawn);

  const anchorRow = await db.query(
    `SELECT * FROM faction_vault_logs WHERE user_id = $1 AND balance_after IS NOT NULL ORDER BY timestamp DESC, id DESC LIMIT 1`,
    [userId]
  );

  let currentBalance = totalDeposited - totalWithdrawn;

  if (anchorRow.rows.length > 0) {
    const anchor = anchorRow.rows[0];
    const anchorBalance = parseFloat(anchor.balance_after);
    const anchorTimestamp = anchor.timestamp;

    const postAnchor = await db.query(
      `SELECT
         COALESCE(SUM(CASE WHEN action_type = 'deposit' THEN amount ELSE 0 END), 0) AS post_deposits,
         COALESCE(SUM(CASE WHEN action_type = 'withdrawal' THEN amount ELSE 0 END), 0) AS post_withdrawals
       FROM faction_vault_logs
       WHERE user_id = $1 AND timestamp > $2`,
      [userId, anchorTimestamp]
    );

    const postDeposits = parseFloat(postAnchor.rows[0].post_deposits);
    const postWithdrawals = parseFloat(postAnchor.rows[0].post_withdrawals);
    currentBalance = anchorBalance + postDeposits - postWithdrawals;
  }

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
  let insertedCount = 0;

  for (const v of logsList) {
    const res = await db.query(
      `INSERT INTO faction_vault_logs (user_id, log_id, timestamp, action_type, amount, balance_after)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, log_id) DO NOTHING`,
      [userId, v.log_id, v.timestamp, v.action_type, v.amount, v.balance_after || null]
    );
    if (res.rowCount > 0) insertedCount++;
  }

  return insertedCount;
}

module.exports = {
  getVaultLogs,
  getVaultSummary,
  setVaultBalance,
  insertVaultLogsBatch
};
