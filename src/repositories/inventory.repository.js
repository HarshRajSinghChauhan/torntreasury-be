const db = require('../config/db');
const { getItemInfo, TORN_ITEM_CATALOG } = require('../config/tornItemsCatalog');
const { extractTradeEvents } = require('../utils/tradeParser');

function getOrCreateInventoryEntry(itemMap, itemId, area) {
  const info = getItemInfo(itemId, area);
  if (!itemMap.has(info.name)) {
    itemMap.set(info.name, {
      item_id: itemId,
      item_name: info.name,
      country: info.country,
      qty_bought: 0,
      total_buy_cost: 0,
      qty_sold: 0,
      total_revenue: 0,
      fees_paid: 0
    });
  }
  return itemMap.get(info.name);
}

async function getAllInventoryItems(userId) {
  const result = await db.query(
    `SELECT * FROM inventory_items WHERE user_id = $1 ORDER BY total_revenue DESC, qty_bought DESC`,
    [userId]
  );
  return result.rows;
}

/**
 * Idempotently rebuilds a specific user's inventory_items ledger from their deduplicated archived_logs.
 */
async function rebuildInventoryFromArchivedLogs(userId) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    const res = await client.query(
      `SELECT log_id, timestamp, log_code, category, title, data_payload
       FROM archived_logs
       WHERE user_id = $1
         AND (
           LOWER(title) LIKE '%buy%'
           OR LOWER(title) LIKE '%sell%'
           OR log_code IN (4440, 4441, 4444, 4445)
           OR LOWER(category) = 'trades'
         )
       ORDER BY timestamp ASC`,
      [userId]
    );

    const itemMap = new Map();

    for (const row of res.rows) {
      const titleLower = (row.title || '').toLowerCase();
      const data = typeof row.data_payload === 'string' ? JSON.parse(row.data_payload) : (row.data_payload || {});

      if (titleLower.includes('abroad buy') || titleLower.includes('shop buy')) {
        const itemId = parseInt(data.item, 10) || 0;
        const qty = parseInt(data.quantity, 10) || 0;
        const costTotal = parseFloat(data.cost_total || (data.cost_each ? data.cost_each * qty : 0)) || 0;

        if (itemId > 0 && qty > 0 && costTotal > 0) {
          const item = getOrCreateInventoryEntry(itemMap, itemId, data.area);
          item.qty_bought += qty;
          item.total_buy_cost += costTotal;
        }
      }

      if (titleLower.includes('market sell') || titleLower.includes('bazaar sell')) {
        const items = data.items || [];
        const costTotal = parseFloat(data.cost_total) || 0;
        const fee = parseFloat(data.fee) || 0;

        for (const it of items) {
          const itemId = parseInt(it.id, 10) || 0;
          const qty = parseInt(it.qty, 10) || 0;

          if (itemId > 0 && qty > 0 && costTotal > 0) {
            const item = getOrCreateInventoryEntry(itemMap, itemId);
            item.qty_sold += qty;
            item.total_revenue += costTotal;
            item.fees_paid += fee;
          }
        }
      }
    }

    const avgCostById = new Map();
    for (const entry of itemMap.values()) {
      if (entry.qty_bought > 0) {
        avgCostById.set(entry.item_id, entry.total_buy_cost / entry.qty_bought);
      }
    }

    for (const tradeEvent of extractTradeEvents(res.rows, avgCostById)) {
      for (const it of tradeEvent.items) {
        const item = getOrCreateInventoryEntry(itemMap, it.itemId);
        if (tradeEvent.type === 'sale') {
          item.qty_sold += it.qty;
          item.total_revenue += it.amount;
        } else if (tradeEvent.type === 'purchase') {
          item.qty_bought += it.qty;
          item.total_buy_cost += it.amount;
        }
      }
    }

    // Strictly delete ONLY this user's rows and re-insert in a single batch query
    await client.query('DELETE FROM inventory_items WHERE user_id = $1', [userId]);

    const itemsToInsert = Array.from(itemMap.values());
    if (itemsToInsert.length > 0) {
      await client.query(
        `INSERT INTO inventory_items (user_id, item_id, item_name, country, qty_bought, total_buy_cost, qty_sold, total_revenue, fees_paid, updated_at)
         SELECT $1, *, CURRENT_TIMESTAMP
         FROM UNNEST($2::int[], $3::varchar[], $4::varchar[], $5::int[], $6::numeric[], $7::int[], $8::numeric[], $9::numeric[])`,
        [
          userId,
          itemsToInsert.map((i) => i.item_id),
          itemsToInsert.map((i) => i.item_name),
          itemsToInsert.map((i) => i.country),
          itemsToInsert.map((i) => i.qty_bought),
          itemsToInsert.map((i) => i.total_buy_cost),
          itemsToInsert.map((i) => i.qty_sold),
          itemsToInsert.map((i) => i.total_revenue),
          itemsToInsert.map((i) => i.fees_paid)
        ]
      );
    }

    await client.query('COMMIT');
    return itemMap.size;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function upsertInventoryItem(userId, item) {
  const result = await db.query(
    `INSERT INTO inventory_items (user_id, item_id, item_name, country, qty_bought, total_buy_cost, qty_sold, total_revenue, fees_paid)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (user_id, item_name) DO UPDATE SET
       item_id = EXCLUDED.item_id,
       country = EXCLUDED.country,
       qty_bought = EXCLUDED.qty_bought,
       total_buy_cost = EXCLUDED.total_buy_cost,
       qty_sold = EXCLUDED.qty_sold,
       total_revenue = EXCLUDED.total_revenue,
       fees_paid = EXCLUDED.fees_paid,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      userId,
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
  rebuildInventoryFromArchivedLogs,
  upsertInventoryItem,
  getItemInfo,
  TORN_ITEM_NAMES: TORN_ITEM_CATALOG
};
