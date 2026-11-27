const db = require('../config/db');

async function getActiveInvestment() {
  const result = await db.query(
    `SELECT * FROM bank_investments WHERE status = 'active' ORDER BY started_timestamp DESC LIMIT 1`
  );
  return result.rows[0] || null;
}

async function getInvestmentHistory(limit = 20) {
  const result = await db.query(
    `SELECT * FROM bank_investments ORDER BY started_timestamp DESC LIMIT $1`,
    [limit]
  );
  return result.rows;
}

async function saveBankInvestment(inv) {
  // If an active one already exists with same started_timestamp, update, else insert
  const existing = await db.query(
    `SELECT id FROM bank_investments WHERE started_timestamp = $1 LIMIT 1`,
    [inv.started_timestamp]
  );

  if (existing.rows.length > 0) {
    const result = await db.query(
      `UPDATE bank_investments 
       SET maturity_timestamp = $1, duration_days = $2, principal = $3, interest_rate = $4, expected_profit = $5, status = $6
       WHERE id = $7
       RETURNING *`,
      [inv.maturity_timestamp, inv.duration_days, inv.principal, inv.interest_rate, inv.expected_profit, inv.status || 'active', existing.rows[0].id]
    );
    return result.rows[0];
  } else {
    const result = await db.query(
      `INSERT INTO bank_investments (started_timestamp, maturity_timestamp, duration_days, principal, interest_rate, expected_profit, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [inv.started_timestamp, inv.maturity_timestamp, inv.duration_days, inv.principal, inv.interest_rate, inv.expected_profit, inv.status || 'active']
    );
    return result.rows[0];
  }
}

module.exports = {
  getActiveInvestment,
  getInvestmentHistory,
  saveBankInvestment
};
