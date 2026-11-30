const db = require('../config/db');

// Official master item dictionary for Torn City goods, plushies, flowers, and items
const TORN_ITEM_NAMES = {
  // Common City Items & Consumables
  180: { name: 'Bottle of Beer', country: 'Torn City', type: 'Alcohol' },
  206: { name: 'Xanax', country: 'South Africa', type: 'Drug' },
  560: { name: 'Fruitcake', country: 'Torn City', type: 'Material' },

  // Official Plushies
  186: { name: 'Sheep Plushie', country: 'Torn City', type: 'Plushie' },
  187: { name: 'Teddy Bear Plushie', country: 'Torn City', type: 'Plushie' },
  215: { name: 'Kitten Plushie', country: 'Torn City', type: 'Plushie' },
  258: { name: 'Jaguar Plushie', country: 'Mexico', type: 'Plushie' },
  261: { name: 'Wolverine Plushie', country: 'Canada', type: 'Plushie' },
  266: { name: 'Nessie Plushie', country: 'United Kingdom', type: 'Plushie' },
  268: { name: 'Red Fox Plushie', country: 'United Kingdom', type: 'Plushie' },
  269: { name: 'Monkey Plushie', country: 'Argentina', type: 'Plushie' },
  273: { name: 'Chamois Plushie', country: 'Switzerland', type: 'Plushie' },
  274: { name: 'Panda Plushie', country: 'China', type: 'Plushie' },
  281: { name: 'Lion Plushie', country: 'South Africa', type: 'Plushie' },
  384: { name: 'Camel Plushie', country: 'United Arab Emirates', type: 'Plushie' },
  618: { name: 'Stingray Plushie', country: 'Cayman Islands', type: 'Plushie' },

  // Official Flowers
  97:  { name: 'Bunch of Flowers', country: 'Torn City', type: 'Flower' },
  129: { name: 'Dozen Roses', country: 'Torn City', type: 'Flower' },
  183: { name: 'Single Red Rose', country: 'Torn City', type: 'Flower' },
  184: { name: 'Bunch of Black Roses', country: 'Torn City', type: 'Flower' },
  260: { name: 'Dahlia', country: 'Mexico', type: 'Flower' },
  263: { name: 'Crocus', country: 'Canada', type: 'Flower' },
  264: { name: 'Orchid', country: 'Hawaii', type: 'Flower' },
  267: { name: 'Heather', country: 'United Kingdom', type: 'Flower' },
  271: { name: 'Ceibo Flower', country: 'Argentina', type: 'Flower' },
  272: { name: 'Edelweiss', country: 'Switzerland', type: 'Flower' },
  276: { name: 'Peony', country: 'China', type: 'Flower' },
  277: { name: 'Cherry Blossom', country: 'Japan', type: 'Flower' },
  282: { name: 'African Violet', country: 'South Africa', type: 'Flower' },
  385: { name: 'Tribulus Omanense', country: 'United Arab Emirates', type: 'Flower' },
  617: { name: 'Banana Orchid', country: 'Cayman Islands', type: 'Flower' }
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
