const db = require('../config/db');

async function getLatestSnapshot() {
  const result = await db.query(
    `SELECT * FROM asset_snapshots ORDER BY timestamp DESC LIMIT 1`
  );
  return result.rows[0] || null;
}

async function getSnapshotHistory(limit = 30) {
  const result = await db.query(
    `SELECT * FROM asset_snapshots ORDER BY timestamp DESC LIMIT $1`,
    [limit]
  );
  return result.rows;
}

async function createSnapshot(data) {
  const result = await db.query(
    `INSERT INTO asset_snapshots 
      (timestamp, pocket_money, city_bank, cayman_bank, faction_vault, points_value, casino_chips, stock_value, items_value, total_net_worth)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      data.timestamp || Math.floor(Date.now() / 1000),
      data.pocket_money || 0,
      data.city_bank || 0,
      data.cayman_bank || 0,
      data.faction_vault || 0,
      data.points_value || 0,
      data.casino_chips || 0,
      data.stock_value || 0,
      data.items_value || 0,
      data.total_net_worth || 0
    ]
  );
  return result.rows[0];
}

module.exports = {
  getLatestSnapshot,
  getSnapshotHistory,
  createSnapshot
};
