const tornItemsData = require('./tornItemsData.json');

/**
 * Travel destination area IDs in Torn City logs
 */
const AREA_NAMES = {
  1: 'Torn City',
  2: 'Mexico',
  3: 'Cayman Islands',
  4: 'Canada',
  5: 'Hawaii',
  6: 'China',
  7: 'Argentina',
  8: 'Switzerland',
  9: 'Canada',
  10: 'United Kingdom',
  11: 'South Africa',
  12: 'Cayman Islands',
  103: 'Torn City'
};

/**
 * Known origin countries for specific foreign items
 */
const ITEM_COUNTRIES = {
  // Mexico
  258: 'Mexico', 259: 'Mexico', 260: 'Mexico', 426: 'Mexico', 430: 'Mexico',
  // Cayman Islands
  617: 'Cayman Islands', 618: 'Cayman Islands', 619: 'Cayman Islands', 620: 'Cayman Islands',
  // Canada
  261: 'Canada', 262: 'Canada', 263: 'Canada', 413: 'Canada', 1483: 'Canada',
  // Hawaii
  264: 'Hawaii', 265: 'Hawaii',
  // United Kingdom
  266: 'United Kingdom', 267: 'United Kingdom', 268: 'United Kingdom', 415: 'United Kingdom', 416: 'United Kingdom', 418: 'United Kingdom',
  // Argentina
  269: 'Argentina', 270: 'Argentina', 271: 'Argentina',
  // Switzerland
  272: 'Switzerland', 273: 'Switzerland', 1491: 'Switzerland',
  // Japan
  277: 'Japan', 278: 'Japan', 279: 'Japan', 294: 'Japan', 433: 'Japan', 434: 'Japan',
  // China
  274: 'China', 275: 'China', 276: 'China', 429: 'China',
  // UAE
  384: 'United Arab Emirates', 385: 'United Arab Emirates',
  // South Africa
  206: 'South Africa', 280: 'South Africa', 281: 'South Africa', 282: 'South Africa'
};

// Build fast lookup map from static 1,509-item catalog JSON (fallback seed before DB overlay loads)
const TORN_ITEM_CATALOG = {};

for (const [idStr, item] of Object.entries(tornItemsData)) {
  const id = parseInt(idStr, 10);
  if (!isNaN(id)) {
    TORN_ITEM_CATALOG[id] = {
      id,
      name: item.name,
      type: item.type || 'Other',
      buy_price: item.buy_price || 0,
      sell_price: item.sell_price || 0,
      market_value: item.market_value || 0,
      is_tradeable: item.is_tradeable !== undefined ? Boolean(item.is_tradeable) : true,
      zero_mv_since: null,
      mv_date: null,
      country: ITEM_COUNTRIES[id] || 'Torn City'
    };
  }
}

/**
 * Hydrates the in-memory item catalog map from PostgreSQL `torn_item_catalog` rows
 * so synchronous callers of `getItemInfo()` immediately receive daily refreshed MVs.
 */
function hydrateItemCatalogOverlay(rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;

  let updated = 0;
  for (const row of rows) {
    const id = parseInt(row.item_id ?? row.id, 10);
    if (isNaN(id) || id <= 0) continue;

    const existing = TORN_ITEM_CATALOG[id];
    const formatLocalDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const mvDateStr = row.mv_date
      ? (row.mv_date instanceof Date ? formatLocalDate(row.mv_date) : String(row.mv_date).slice(0, 10))
      : (existing?.mv_date || null);
    const zeroMvSinceStr = row.zero_mv_since
      ? (row.zero_mv_since instanceof Date ? formatLocalDate(row.zero_mv_since) : String(row.zero_mv_since).slice(0, 10))
      : null;

    TORN_ITEM_CATALOG[id] = {
      id,
      name: String(row.name || existing?.name || `Item #${id}`),
      type: String(row.category || row.type || existing?.type || 'Other'),
      buy_price: Number(row.buy_price ?? existing?.buy_price ?? 0) || 0,
      sell_price: Number(row.sell_price ?? existing?.sell_price ?? 0) || 0,
      market_value: Number(row.market_value ?? existing?.market_value ?? 0) || 0,
      is_tradeable: row.is_tradeable !== undefined ? Boolean(row.is_tradeable) : (existing?.is_tradeable ?? true),
      zero_mv_since: zeroMvSinceStr,
      mv_date: mvDateStr,
      country: ITEM_COUNTRIES[id] || existing?.country || 'Torn City'
    };
    updated++;
  }
  return updated;
}

/**
 * Returns authoritative item info by Torn Item ID.
 * Optionally takes an abroad area ID from travel logs to infer country.
 */
function getItemInfo(id, areaId = null) {
  const numericId = parseInt(id, 10);
  const catalogEntry = TORN_ITEM_CATALOG[numericId];
  const fallbackCountry = (areaId && AREA_NAMES[areaId]) ? AREA_NAMES[areaId] : 'Torn City';

  if (catalogEntry) {
    return {
      ...catalogEntry,
      country: catalogEntry.country !== 'Torn City' ? catalogEntry.country : fallbackCountry
    };
  }

  return {
    id: numericId,
    name: `Item #${numericId}`,
    type: 'Other',
    buy_price: 0,
    sell_price: 0,
    market_value: 0,
    is_tradeable: true,
    zero_mv_since: null,
    mv_date: null,
    country: ITEM_COUNTRIES[numericId] || fallbackCountry
  };
}

function getKnownItemCategories() {
  const set = new Set();
  for (const item of Object.values(TORN_ITEM_CATALOG)) {
    if (item.type && item.type !== 'Unused') {
      set.add(item.type);
    }
  }
  return Array.from(set).sort();
}

module.exports = {
  TORN_ITEM_CATALOG,
  getItemInfo,
  hydrateItemCatalogOverlay,
  getKnownItemCategories,
  ITEM_COUNTRIES,
  AREA_NAMES
};
