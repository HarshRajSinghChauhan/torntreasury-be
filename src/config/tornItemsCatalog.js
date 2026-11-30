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

// Build fast lookup map from official 1,509-item catalog JSON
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
      country: ITEM_COUNTRIES[id] || 'Torn City'
    };
  }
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
    country: ITEM_COUNTRIES[numericId] || fallbackCountry
  };
}

module.exports = {
  TORN_ITEM_CATALOG,
  getItemInfo,
  ITEM_COUNTRIES,
  AREA_NAMES
};
