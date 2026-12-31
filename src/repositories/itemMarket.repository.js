const db = require('../config/db');
const {
  DEFAULT_SELL_ADVISOR_PREFS,
  sanitizeSellAdvisorPrefs
} = require('../utils/sellAdvisor');

let ensureTablesPromise = null;

async function ensureItemMarketTables() {
  if (!ensureTablesPromise) {
    ensureTablesPromise = db.query(`
      CREATE TABLE IF NOT EXISTS torn_item_catalog (
        item_id INT PRIMARY KEY,
        name VARCHAR(150) NOT NULL,
        category VARCHAR(80) NOT NULL DEFAULT 'Other',
        buy_price BIGINT NOT NULL DEFAULT 0,
        sell_price BIGINT NOT NULL DEFAULT 0,
        market_value BIGINT NOT NULL DEFAULT 0,
        is_tradeable BOOLEAN NOT NULL DEFAULT TRUE,
        zero_mv_since DATE,
        mv_date DATE,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS torn_item_price_history (
        item_id INT NOT NULL,
        price_date DATE NOT NULL,
        market_value BIGINT NOT NULL,
        PRIMARY KEY (item_id, price_date)
      );

      CREATE TABLE IF NOT EXISTS user_inventory_snapshots (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        items_payload JSONB NOT NULL DEFAULT '[]'::jsonb,
        categories_fetched INT NOT NULL DEFAULT 0,
        total_unique INT NOT NULL DEFAULT 0,
        fetched_at BIGINT NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS user_inventory_locks (
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        item_id INT NOT NULL,
        locked_qty INT NOT NULL DEFAULT 0,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, item_id)
      );

      CREATE TABLE IF NOT EXISTS user_inventory_settings (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        default_trade_pct NUMERIC(6, 2) NOT NULL DEFAULT 98,
        market_fee_pct NUMERIC(5, 2) NOT NULL DEFAULT 5,
        category_trade_pcts JSONB NOT NULL DEFAULT '{}'::jsonb,
        sell_advisor_prefs JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      ALTER TABLE user_inventory_settings
        ADD COLUMN IF NOT EXISTS sell_advisor_prefs JSONB NOT NULL DEFAULT '{}'::jsonb;
    `).catch((err) => {
      ensureTablesPromise = null;
      throw err;
    });
  }
  return ensureTablesPromise;
}

function toDateOnlyString(val) {
  if (!val) return null;
  if (val instanceof Date) {
    // node-pg returns DATE columns as JS Date at LOCAL midnight, so avoid toISOString()
    // which shifts positive-UTC timezones (e.g. IST +05:30) back by 1 day.
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

/**
 * Returns global MV catalog sync metadata (1 tiny SQL query).
 */
async function getLatestMvMeta() {
  await ensureItemMarketTables();
  const res = await db.query(
    `SELECT
       COUNT(*)::int AS total_items,
       COUNT(*) FILTER (WHERE market_value > 0)::int AS non_zero_items,
       COUNT(*) FILTER (WHERE is_tradeable = FALSE)::int AS untradeable_items,
       TO_CHAR(MAX(mv_date), 'YYYY-MM-DD') AS latest_mv_date,
       TO_CHAR((SELECT MIN(price_date) FROM torn_item_price_history), 'YYYY-MM-DD') AS earliest_history_date,
       MAX(updated_at) AS updated_at
     FROM torn_item_catalog`
  );
  const row = res.rows[0] || {};
  return {
    total_items: row.total_items || 0,
    non_zero_items: row.non_zero_items || 0,
    untradeable_items: row.untradeable_items || 0,
    latest_mv_date: toDateOnlyString(row.latest_mv_date),
    earliest_history_date: toDateOnlyString(row.earliest_history_date),
    updated_at: row.updated_at || null
  };
}

/**
 * Loads all rows from torn_item_catalog (for startup hydration of the in-memory overlay).
 */
async function getAllCatalogRows() {
  await ensureItemMarketTables();
  const res = await db.query(
    `SELECT
       item_id, name, category, buy_price, sell_price, market_value, is_tradeable,
       TO_CHAR(zero_mv_since, 'YYYY-MM-DD') AS zero_mv_since,
       TO_CHAR(mv_date, 'YYYY-MM-DD') AS mv_date,
       updated_at
     FROM torn_item_catalog
     ORDER BY item_id ASC`
  );
  return res.rows;
}

/**
 * Upserts the entire global Torn item catalog in 1 batched UNNEST query
 * and records daily MV history (market_value > 0 only) in 1 batched UNNEST query.
 * Total cost: strictly 2 SQL statements/day (~60 ops/month on Prisma Postgres Free).
 */
async function upsertGlobalCatalogAndHistory(items, mvDate) {
  if (!Array.isArray(items) || items.length === 0 || !mvDate) {
    return { catalogCount: 0, historyCount: 0 };
  }
  await ensureItemMarketTables();

  const itemIds = [];
  const names = [];
  const categories = [];
  const buyPrices = [];
  const sellPrices = [];
  const marketValues = [];
  const isTradeables = [];
  const mvDates = [];

  const histIds = [];
  const histDates = [];
  const histMvs = [];

  const seenIds = new Set();

  for (const raw of items) {
    const itemId = parseInt(raw.item_id ?? raw.id, 10);
    if (!Number.isFinite(itemId) || itemId <= 0 || seenIds.has(itemId)) continue;
    seenIds.add(itemId);

    const name = String(raw.name || `Item #${itemId}`).slice(0, 150);
    const category = String(raw.category || raw.type || 'Other').slice(0, 80);
    const buyPrice = Math.max(0, Math.round(Number(raw.buy_price) || 0));
    const sellPrice = Math.max(0, Math.round(Number(raw.sell_price) || 0));
    const mv = Math.max(0, Math.round(Number(raw.market_value) || 0));
    const tradeable = raw.is_tradeable !== undefined ? Boolean(raw.is_tradeable) : true;

    itemIds.push(itemId);
    names.push(name);
    categories.push(category);
    buyPrices.push(buyPrice);
    sellPrices.push(sellPrice);
    marketValues.push(mv);
    isTradeables.push(tradeable);
    mvDates.push(mvDate);

    // Only keep non-zero MV rows in daily history; zero-MV duration is tracked via zero_mv_since.
    if (mv > 0) {
      histIds.push(itemId);
      histDates.push(mvDate);
      histMvs.push(mv);
    }
  }

  if (itemIds.length === 0) {
    return { catalogCount: 0, historyCount: 0 };
  }

  const catalogRes = await db.query(
    `INSERT INTO torn_item_catalog (
       item_id, name, category, buy_price, sell_price, market_value, is_tradeable, mv_date, zero_mv_since, updated_at
     )
     SELECT
       u.item_id, u.name, u.category, u.buy_price, u.sell_price, u.market_value, u.is_tradeable, u.mv_date,
       CASE WHEN u.market_value = 0 THEN u.mv_date ELSE NULL END,
       CURRENT_TIMESTAMP
     FROM UNNEST(
       $1::int[], $2::varchar[], $3::varchar[], $4::bigint[], $5::bigint[], $6::bigint[], $7::boolean[], $8::date[]
     ) AS u(item_id, name, category, buy_price, sell_price, market_value, is_tradeable, mv_date)
     ON CONFLICT (item_id) DO UPDATE SET
       name = EXCLUDED.name,
       category = EXCLUDED.category,
       buy_price = EXCLUDED.buy_price,
       sell_price = EXCLUDED.sell_price,
       market_value = EXCLUDED.market_value,
       is_tradeable = EXCLUDED.is_tradeable,
       mv_date = EXCLUDED.mv_date,
       zero_mv_since = CASE
         WHEN EXCLUDED.market_value > 0 THEN NULL
         ELSE COALESCE(torn_item_catalog.zero_mv_since, EXCLUDED.mv_date)
       END,
       updated_at = CURRENT_TIMESTAMP`,
    [itemIds, names, categories, buyPrices, sellPrices, marketValues, isTradeables, mvDates]
  );

  let historyCount = 0;
  if (histIds.length > 0) {
    const histRes = await db.query(
      `INSERT INTO torn_item_price_history (item_id, price_date, market_value)
       SELECT * FROM UNNEST($1::int[], $2::date[], $3::bigint[])
       ON CONFLICT (item_id, price_date) DO UPDATE SET
         market_value = EXCLUDED.market_value`,
      [histIds, histDates, histMvs]
    );
    historyCount = histRes.rowCount || 0;
  }

  return {
    catalogCount: catalogRes.rowCount || 0,
    historyCount
  };
}

/**
 * Fetches historical daily MV points for a specific item ID (defaults to last 90 days).
 */
async function getItemPriceHistory(itemId, days = 90, refDate = null) {
  await ensureItemMarketTables();
  const safeDays = Math.min(730, Math.max(1, parseInt(days, 10) || 90));
  const params = [parseInt(itemId, 10), safeDays];
  let whereClause = `price_date >= CURRENT_DATE - ($2::int - 1)`;
  if (refDate) {
    params.push(refDate);
    whereClause = `price_date >= ($3::date - ($2::int - 1)) AND price_date <= $3::date`;
  }
  const res = await db.query(
    `SELECT TO_CHAR(price_date, 'YYYY-MM-DD') AS price_date, market_value
     FROM torn_item_price_history
     WHERE item_id = $1
       AND ${whereClause}
     ORDER BY price_date ASC`,
    params
  );
  return res.rows.map((r) => ({
    price_date: toDateOnlyString(r.price_date),
    market_value: Number(r.market_value) || 0
  }));
}

/**
 * Fetches 7d and 30d baseline MVs for a batch of item IDs in 1 single SQL query.
 * Uses the nearest available point <= (refDate - 7) and <= (refDate - 29) within a 35-day scan.
 */
async function getBatchMvChanges(itemIds, refDate) {
  if (!Array.isArray(itemIds) || itemIds.length === 0 || !refDate) {
    return new Map();
  }
  await ensureItemMarketTables();
  const uniqueIds = Array.from(new Set(itemIds.map((id) => parseInt(id, 10)).filter((n) => Number.isFinite(n) && n > 0)));
  if (uniqueIds.length === 0) return new Map();

  const res = await db.query(
    `SELECT
       item_id,
       (ARRAY_AGG(market_value ORDER BY price_date DESC) FILTER (WHERE price_date <= ($2::date - 7)))[1] AS mv_7d,
       (ARRAY_AGG(TO_CHAR(price_date, 'YYYY-MM-DD') ORDER BY price_date DESC) FILTER (WHERE price_date <= ($2::date - 7)))[1] AS date_7d,
       (ARRAY_AGG(market_value ORDER BY price_date DESC) FILTER (WHERE price_date <= ($2::date - 29)))[1] AS mv_30d,
       (ARRAY_AGG(TO_CHAR(price_date, 'YYYY-MM-DD') ORDER BY price_date DESC) FILTER (WHERE price_date <= ($2::date - 29)))[1] AS date_30d,
       ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY market_value) FILTER (WHERE price_date >= ($2::date - 29))) AS mv_30d_median,
       MAX(market_value) FILTER (WHERE price_date >= ($2::date - 29)) AS mv_30d_high,
       (ARRAY_AGG(TO_CHAR(price_date, 'YYYY-MM-DD') ORDER BY market_value DESC, price_date DESC) FILTER (WHERE price_date >= ($2::date - 29)))[1] AS date_30d_high,
       MIN(market_value) FILTER (WHERE price_date >= ($2::date - 29)) AS mv_30d_low,
       ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY market_value) FILTER (WHERE price_date >= ($2::date - 30) AND price_date <= ($2::date - 15))) AS mv_pre_dip_median,
       COUNT(*) FILTER (WHERE price_date >= ($2::date - 29))::int AS mv_history_days
     FROM torn_item_price_history
     WHERE item_id = ANY($1::int[])
       AND price_date >= ($2::date - 35)
       AND price_date <= $2::date
     GROUP BY item_id`,
    [uniqueIds, refDate]
  );

  const map = new Map();
  for (const row of res.rows) {
    map.set(parseInt(row.item_id, 10), {
      mv_7d: row.mv_7d !== null && row.mv_7d !== undefined ? Number(row.mv_7d) : null,
      date_7d: row.date_7d || null,
      mv_30d: row.mv_30d !== null && row.mv_30d !== undefined ? Number(row.mv_30d) : null,
      date_30d: row.date_30d || null,
      mv_30d_median: row.mv_30d_median !== null && row.mv_30d_median !== undefined ? Number(row.mv_30d_median) : null,
      mv_30d_high: row.mv_30d_high !== null && row.mv_30d_high !== undefined ? Number(row.mv_30d_high) : null,
      date_30d_high: row.date_30d_high || null,
      mv_30d_low: row.mv_30d_low !== null && row.mv_30d_low !== undefined ? Number(row.mv_30d_low) : null,
      mv_pre_dip_median: row.mv_pre_dip_median !== null && row.mv_pre_dip_median !== undefined ? Number(row.mv_pre_dip_median) : null,
      mv_history_days: Number(row.mv_history_days) || 0
    });
  }
  return map;
}

async function getUserInventorySnapshot(userId) {
  await ensureItemMarketTables();
  const res = await db.query(
    `SELECT user_id, items_payload, categories_fetched, total_unique, fetched_at, updated_at
     FROM user_inventory_snapshots
     WHERE user_id = $1
     LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function upsertUserInventorySnapshot(userId, { items, categoriesFetched, fetchedAt }) {
  await ensureItemMarketTables();
  const list = Array.isArray(items) ? items : [];
  const res = await db.query(
    `INSERT INTO user_inventory_snapshots (
       user_id, items_payload, categories_fetched, total_unique, fetched_at, updated_at
     )
     VALUES ($1, $2::jsonb, $3, $4, $5, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       items_payload = EXCLUDED.items_payload,
       categories_fetched = EXCLUDED.categories_fetched,
       total_unique = EXCLUDED.total_unique,
       fetched_at = EXCLUDED.fetched_at,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      userId,
      JSON.stringify(list),
      parseInt(categoriesFetched, 10) || 0,
      list.length,
      parseInt(fetchedAt, 10) || Math.floor(Date.now() / 1000)
    ]
  );
  return res.rows[0];
}

async function getUserInventoryLocks(userId) {
  await ensureItemMarketTables();
  const res = await db.query(
    `SELECT item_id, locked_qty
     FROM user_inventory_locks
     WHERE user_id = $1 AND locked_qty > 0`,
    [userId]
  );
  const map = {};
  for (const row of res.rows) {
    map[parseInt(row.item_id, 10)] = Math.max(0, parseInt(row.locked_qty, 10) || 0);
  }
  return map;
}

async function setUserInventoryLock(userId, itemId, lockedQty) {
  await ensureItemMarketTables();
  const pid = parseInt(itemId, 10);
  const qty = Math.max(0, Math.floor(Number(lockedQty) || 0));

  if (!Number.isFinite(pid) || pid <= 0) {
    throw new Error('Invalid item_id');
  }

  if (qty <= 0) {
    await db.query(
      `DELETE FROM user_inventory_locks WHERE user_id = $1 AND item_id = $2`,
      [userId, pid]
    );
    return { item_id: pid, locked_qty: 0 };
  }

  const res = await db.query(
    `INSERT INTO user_inventory_locks (user_id, item_id, locked_qty, updated_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id, item_id) DO UPDATE SET
       locked_qty = EXCLUDED.locked_qty,
       updated_at = CURRENT_TIMESTAMP
     RETURNING item_id, locked_qty`,
    [userId, pid, qty]
  );
  return {
    item_id: parseInt(res.rows[0].item_id, 10),
    locked_qty: parseInt(res.rows[0].locked_qty, 10)
  };
}

async function getUserInventorySettings(userId) {
  await ensureItemMarketTables();
  const res = await db.query(
    `SELECT default_trade_pct, market_fee_pct, category_trade_pcts, sell_advisor_prefs, updated_at
     FROM user_inventory_settings
     WHERE user_id = $1
     LIMIT 1`,
    [userId]
  );
  const row = res.rows[0];
  if (!row) {
    return {
      default_trade_pct: 98,
      market_fee_pct: 5,
      category_trade_pcts: {},
      sell_advisor_prefs: { ...DEFAULT_SELL_ADVISOR_PREFS, item_overrides: {} }
    };
  }
  return {
    default_trade_pct: Number(row.default_trade_pct ?? 98),
    market_fee_pct: Number(row.market_fee_pct) === 15 ? 15 : 5,
    category_trade_pcts: (row.category_trade_pcts && typeof row.category_trade_pcts === 'object')
      ? row.category_trade_pcts
      : {},
    sell_advisor_prefs: sanitizeSellAdvisorPrefs(row.sell_advisor_prefs, DEFAULT_SELL_ADVISOR_PREFS)
  };
}

async function upsertUserInventorySettings(userId, patch = {}) {
  await ensureItemMarketTables();
  const existing = await getUserInventorySettings(userId);

  let defaultTradePct = existing.default_trade_pct;
  if (patch.default_trade_pct !== undefined) {
    const parsed = Number(patch.default_trade_pct);
    if (Number.isFinite(parsed)) {
      defaultTradePct = Math.min(200, Math.max(1, Math.round(parsed * 100) / 100));
    }
  }

  let marketFeePct = existing.market_fee_pct;
  if (patch.market_fee_pct !== undefined) {
    const parsedFee = Number(patch.market_fee_pct);
    marketFeePct = parsedFee === 15 ? 15 : 5;
  }

  let categoryTradePcts = existing.category_trade_pcts;
  if (patch.category_trade_pcts !== undefined && patch.category_trade_pcts && typeof patch.category_trade_pcts === 'object') {
    const cleaned = {};
    for (const [cat, val] of Object.entries(patch.category_trade_pcts)) {
      const key = String(cat || '').trim().slice(0, 80);
      if (!key) continue;
      if (val === null || val === '' || val === undefined) continue;
      const num = Number(val);
      if (Number.isFinite(num) && num >= 1 && num <= 200) {
        cleaned[key] = Math.round(num * 100) / 100;
      }
    }
    categoryTradePcts = cleaned;
  }

  const sellAdvisorPrefs = patch.sell_advisor_prefs !== undefined
    ? sanitizeSellAdvisorPrefs(patch.sell_advisor_prefs, existing.sell_advisor_prefs)
    : existing.sell_advisor_prefs;

  await db.query(
    `INSERT INTO user_inventory_settings (
       user_id, default_trade_pct, market_fee_pct, category_trade_pcts, sell_advisor_prefs, updated_at
     )
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       default_trade_pct = EXCLUDED.default_trade_pct,
       market_fee_pct = EXCLUDED.market_fee_pct,
       category_trade_pcts = EXCLUDED.category_trade_pcts,
       sell_advisor_prefs = EXCLUDED.sell_advisor_prefs,
       updated_at = CURRENT_TIMESTAMP`,
    [
      userId,
      defaultTradePct,
      marketFeePct,
      JSON.stringify(categoryTradePcts),
      JSON.stringify(sellAdvisorPrefs)
    ]
  );

  return {
    default_trade_pct: defaultTradePct,
    market_fee_pct: marketFeePct,
    category_trade_pcts: categoryTradePcts,
    sell_advisor_prefs: sellAdvisorPrefs
  };
}

module.exports = {
  ensureItemMarketTables,
  getLatestMvMeta,
  getAllCatalogRows,
  upsertGlobalCatalogAndHistory,
  getItemPriceHistory,
  getBatchMvChanges,
  getUserInventorySnapshot,
  upsertUserInventorySnapshot,
  getUserInventoryLocks,
  setUserInventoryLock,
  getUserInventorySettings,
  upsertUserInventorySettings,
  toDateOnlyString
};
