const db = require('../config/db');

async function getAllInventoryItems() {
  const result = await db.query(
    `SELECT * FROM inventory_items ORDER BY total_revenue DESC, qty_bought DESC`
  );
  return result.rows;
}

async function upsertInventoryItem(item) {
  const result = await db.query(
    `INSERT INTO inventory_items (item_id, item_name, country, qty_bought, total_buy_cost, qty_sold, total_revenue, fees_paid)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (item_name) DO UPDATE SET
       item_id = EXCLUDED.item_id,
       country = EXCLUDED.country,
       qty_bought = inventory_items.qty_bought + EXCLUDED.qty_bought,
       total_buy_cost = inventory_items.total_buy_cost + EXCLUDED.total_buy_cost,
       qty_sold = inventory_items.qty_sold + EXCLUDED.qty_sold,
       total_revenue = inventory_items.total_revenue + EXCLUDED.total_revenue,
       fees_paid = inventory_items.fees_paid + EXCLUDED.fees_paid,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      item.item_id || 0,
      item.item_name,
      item.country || 'Torn City',
      item.qty_bought || 0,
      item.total_buy_cost || 0,
      item.qty_sold || 0,
      item.total_revenue || 0,
      item.fees_paid || 0
    ]
  );
  return result.rows[0];
}

module.exports = {
  getAllInventoryItems,
  upsertInventoryItem
};
