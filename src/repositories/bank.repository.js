const db = require('../config/db');
const { buildPaginationMeta, DEFAULT_LIMIT } = require('../utils/pagination');

async function getActiveInvestment(userId) {
  const result = await db.query(
    `SELECT * FROM bank_investments WHERE user_id = $1 AND status = 'active' ORDER BY started_timestamp DESC LIMIT 1`,
    [userId]
  );
  return result.rows[0] || null;
}

async function fetchBankHistoryRows(userId, limit, offset = 0) {
  const result = await db.query(
    `SELECT * FROM bank_investments
     WHERE user_id = $1
     ORDER BY started_timestamp DESC, id DESC
     LIMIT $2 OFFSET $3`,
    [userId, limit, offset]
  );
  return result.rows;
}

async function getInvestmentHistory(userId, limit = 20) {
  return await fetchBankHistoryRows(userId, limit, 0);
}

async function getInvestmentHistoryPaginated(userId, page = 1, limit = DEFAULT_LIMIT) {
  const countRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM bank_investments WHERE user_id = $1`,
    [userId]
  );
  const total = countRes.rows[0]?.total || 0;
  const pagination = buildPaginationMeta(total, page, limit);
  const safeOffset = (pagination.page - 1) * pagination.limit;
  const items = await fetchBankHistoryRows(userId, pagination.limit, safeOffset);

  return {
    items,
    pagination
  };
}

async function saveBankInvestment(userId, inv) {
  const existing = await db.query(
    `SELECT id FROM bank_investments WHERE user_id = $1 AND started_timestamp = $2 LIMIT 1`,
    [userId, inv.started_timestamp]
  );

  // Close out any stale active rows for other investment cycles so only the current investment stays active
  if ((inv.status || 'active') === 'active') {
    await db.query(
      `UPDATE bank_investments
       SET status = CASE WHEN maturity_timestamp <= $3 THEN 'matured' ELSE 'withdrawn' END
       WHERE user_id = $1 AND status = 'active' AND started_timestamp <> $2`,
      [userId, inv.started_timestamp, inv.now || Math.floor(Date.now() / 1000)]
    );
  }

  if (existing.rows.length > 0) {
    const result = await db.query(
      `UPDATE bank_investments
       SET maturity_timestamp = $1, duration_days = $2, principal = $3, interest_rate = $4, expected_profit = $5, status = $6
       WHERE id = $7 AND user_id = $8
       RETURNING *`,
      [inv.maturity_timestamp, inv.duration_days, inv.principal, inv.interest_rate, inv.expected_profit, inv.status || 'active', existing.rows[0].id, userId]
    );
    return result.rows[0];
  } else {
    const result = await db.query(
      `INSERT INTO bank_investments (user_id, started_timestamp, maturity_timestamp, duration_days, principal, interest_rate, expected_profit, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [userId, inv.started_timestamp, inv.maturity_timestamp, inv.duration_days, inv.principal, inv.interest_rate, inv.expected_profit, inv.status || 'active']
    );
    return result.rows[0];
  }
}

async function closeActiveInvestments(userId, nowTs) {
  await db.query(
    `UPDATE bank_investments
     SET status = CASE WHEN maturity_timestamp <= $2 THEN 'matured' ELSE 'withdrawn' END
     WHERE user_id = $1 AND status = 'active'`,
    [userId, nowTs || Math.floor(Date.now() / 1000)]
  );
}

async function getRecentBankLogs(userId) {
  const result = await db.query(
    `SELECT log_id, timestamp, log_code, data_payload
     FROM archived_logs
     WHERE user_id = $1 AND log_code IN (5450, 5451)
     ORDER BY timestamp DESC
     LIMIT 10`,
    [userId]
  );
  return result.rows;
}

module.exports = {
  getActiveInvestment,
  getInvestmentHistory,
  getInvestmentHistoryPaginated,
  saveBankInvestment,
  closeActiveInvestments,
  getRecentBankLogs
};
