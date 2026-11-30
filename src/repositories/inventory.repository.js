const db = require('../config/db');

// Master item dictionary for Torn City goods
const TORN_ITEM_NAMES = {
  180: { name: 'Beer', country: 'Torn City' },
  206: { name: 'Xanax', country: 'South Africa' },
  258: { name: 'Chamois Plushie', country: 'Switzerland' },
  260: { name: 'Jaguar Plushie', country: 'Mexico' },
  261: { name: 'Kitsune Plushie', country: 'Japan' },
  263: { name: 'Monkey Plushie', country: 'Argentina' },
  264: { name: 'Red Fox Plushie', country: 'United Kingdom' },
  266: { name: 'Nessie Plushie', country: 'United Kingdom' },
  268: { name: 'Heather', country: 'United Kingdom' },
  269: { name: 'African Violet', country: 'South Africa' },
  271: { name: 'Cherry Blossom', country: 'Japan' },
  272: { name: 'Peony', country: 'China' },
  273: { name: 'Ceibo Flower', country: 'Argentina' },
  274: { name: 'Edelweiss', country: 'Switzerland' },
  281: { name: 'Wolverine Plushie', country: 'Canada' },
  282: { name: 'Stingray Plushie', country: 'Cayman Islands' },
  384: { name: 'Camel Plushie', country: 'United Arab Emirates' },
  385: { name: 'Panda Plushie', country: 'China' },
  560: { name: 'Fruitcake', country: 'Torn City' },
  617: { name: 'Banana Orchid', country: 'Cayman Islands' },
  618: { name: 'Tribulus Omanense', country: 'United Arab Emirates' }
};

async function getAllInventoryItems() {
  const result = await db.query(
    `SELECT * FROM inventory_items ORDER BY total_revenue DESC, qty_bought DESC`
  );
  return result.rows;
}

/**
 * Idempotently rebuilds the inventory_items ledger from deduplicated archived_logs.
 * Prevents inflation/duplication bugs caused by re-syncing the same trade logs.
 */
async function rebuildInventoryFromArchivedLogs() {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // Fetch all deduplicated trade logs
    const res = await client.query(
      `SELECT log_id, timestamp, title, data_payload 
       FROM archived_logs 
       WHERE LOWER(title) LIKE '%buy%' OR LOWER(title) LIKE '%sell%'
       ORDER BY timestamp ASC`
    );

    const itemMap = new Map();

    for (const row of res.rows) {
      const titleLower = (row.title || '').toLowerCase();
      const data = typeof row.data_payload === 'string' ? JSON.parse(row.data_payload) : (row.data_payload || {});

      // Purchases abroad or in shops
      if (titleLower.includes('abroad buy') || titleLower.includes('shop buy')) {
        const itemId = parseInt(data.item, 10) || 0;
        const qty = parseInt(data.quantity, 10) || 0;
        const costTotal = parseFloat(data.cost_total || (data.cost_each ? data.cost_each * qty : 0)) || 0;

        if (itemId > 0 && qty > 0 && costTotal > 0) {
          const info = TORN_ITEM_NAMES[itemId] || { name: `Item #${itemId}`, country: 'Overseas' };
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
          const item = itemMap.get(info.name);
          item.qty_bought += qty;
          item.total_buy_cost += costTotal;
        }
      }

      // Market or Bazaar sales
      if (titleLower.includes('market sell') || titleLower.includes('bazaar sell')) {
        const items = data.items || [];
        const costTotal = parseFloat(data.cost_total) || 0;
        const fee = parseFloat(data.fee) || 0;

        for (const it of items) {
          const itemId = parseInt(it.id, 10) || 0;
          const qty = parseInt(it.qty, 10) || 0;

          if (itemId > 0 && qty > 0 && costTotal > 0) {
            const info = TORN_ITEM_NAMES[itemId] || { name: `Item #${itemId}`, country: 'Overseas' };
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
            const item = itemMap.get(info.name);
            item.qty_sold += qty;
            item.total_revenue += costTotal;
            item.fees_paid += fee;
          }
        }
      }
    }

    // Clear existing inventory_items
    await client.query('DELETE FROM inventory_items');

    // Insert clean aggregated items
    for (const item of itemMap.values()) {
      await client.query(
        `INSERT INTO inventory_items (item_id, item_name, country, qty_bought, total_buy_cost, qty_sold, total_revenue, fees_paid, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)`,
        [
          item.item_id,
          item.item_name,
          item.country,
          item.qty_bought,
          item.total_buy_cost,
          item.qty_sold,
          item.total_revenue,
          item.fees_paid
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

async function upsertInventoryItem(item) {
  const result = await db.query(
    `INSERT INTO inventory_items (item_id, item_name, country, qty_bought, total_buy_cost, qty_sold, total_revenue, fees_paid)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (item_name) DO UPDATE SET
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
  TORN_ITEM_NAMES
};
