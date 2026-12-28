/**
 * Tracks Torn API rate limit per user (rolling 60-second window, max 100 requests per key).
 */
class RateLimitTracker {
  static userBuckets = new Map();

  static getBucket(scope = 'global') {
    const key = scope || 'global';
    if (!this.userBuckets.has(key)) {
      this.userBuckets.set(key, {
        calls: [],
        lastHeaderLimit: 100,
        lastHeaderRemaining: null
      });
    }
    return this.userBuckets.get(key);
  }

  static recordCall(headers = null, scope = 'global') {
    const bucket = this.getBucket(scope);
    const now = Date.now();
    bucket.calls.push(now);
    this.cleanOldCalls(bucket);

    if (headers) {
      const limit = headers.get ? headers.get('x-ratelimit-limit') : headers['x-ratelimit-limit'];
      const remaining = headers.get ? headers.get('x-ratelimit-remaining') : headers['x-ratelimit-remaining'];
      if (limit) bucket.lastHeaderLimit = parseInt(limit, 10);
      if (remaining !== undefined && remaining !== null) {
        bucket.lastHeaderRemaining = parseInt(remaining, 10);
      }
    }
  }

  static cleanOldCalls(bucket) {
    const oneMinuteAgo = Date.now() - 60000;
    bucket.calls = bucket.calls.filter(t => t > oneMinuteAgo);
  }

  static getStatus(scope = 'global') {
    const bucket = this.getBucket(scope);
    this.cleanOldCalls(bucket);
    const used = bucket.calls.length;
    const limit = bucket.lastHeaderLimit || 100;
    const remaining = bucket.lastHeaderRemaining !== null
      ? Math.min(bucket.lastHeaderRemaining, Math.max(0, limit - used))
      : Math.max(0, limit - used);

    const oldest = bucket.calls[0] || null;
    const resetInSeconds = oldest ? Math.max(1, Math.ceil((oldest + 60000 - Date.now()) / 1000)) : 0;

    return {
      used,
      limit,
      remaining,
      reset_in_seconds: resetInSeconds
    };
  }
}

class TornApiService {
  static getRateLimitStatus(userId = 'global') {
    return RateLimitTracker.getStatus(userId);
  }

  static recordApiCall(headers = null, userId = 'global') {
    RateLimitTracker.recordCall(headers, userId);
  }

  /**
   * Shared backward pagination helper for Torn user selections (`log`, `attacks`) capped at 100 entries/page.
   */
  static async fetchPaginatedUserSelection({
    apiKey,
    selection,
    dataKey,
    getTimestamp,
    fromTimestamp = null,
    userId = 'global',
    maxPages = 15
  }) {
    if (!apiKey) return {};

    const collected = {};
    const now = Math.floor(Date.now() / 1000);
    let currentTo = now;
    let page = 0;

    while (page < maxPages) {
      page++;
      RateLimitTracker.recordCall(null, userId);

      let url = `https://api.torn.com/user/?selections=${selection}&to=${currentTo}&key=${apiKey}`;
      if (fromTimestamp) {
        url += `&from=${fromTimestamp}`;
      }

      const res = await fetch(url, { headers: { 'User-Agent': 'TornTreasury/1.0' } });
      RateLimitTracker.recordCall(res.headers, userId);
      const json = await res.json();
      if (json.error) {
        console.error(`Error fetching ${selection} since ${fromTimestamp} for user ${userId}: ${json.error.error}`);
        break;
      }

      const batch = json[dataKey] || {};
      const entries = Object.entries(batch);
      if (entries.length === 0) break;

      let minTs = Infinity;
      let newCount = 0;

      for (const [id, entry] of entries) {
        if (!collected[id]) {
          collected[id] = entry;
          newCount++;
        }
        const ts = getTimestamp(entry);
        if (ts > 0 && ts < minTs) minTs = ts;
      }

      if (entries.length < 100) break;
      if (fromTimestamp && minTs <= fromTimestamp) break;
      if (newCount === 0 || minTs === Infinity) break;

      currentTo = minTs - 1;
      await new Promise(r => setTimeout(r, 400));
    }

    return collected;
  }

  /**
   * Fetches all logs since fromTimestamp (with a 10s overlap buffer), paginating backwards if >100 actions occurred.
   */
  static async fetchLogsSince(apiKey, fromTimestamp = null, userId = 'global', maxPages = 15) {
    const safeFrom = fromTimestamp ? Math.max(0, parseInt(fromTimestamp, 10) - 10) : null;
    return this.fetchPaginatedUserSelection({
      apiKey,
      selection: 'log',
      dataKey: 'log',
      getTimestamp: (e) => parseInt(e.timestamp, 10) || 0,
      fromTimestamp: safeFrom,
      userId,
      maxPages
    });
  }

  /**
   * Fetches all attack records since fromTimestamp (with a 120s overlap buffer) so no war/outside hits are missed.
   */
  static async fetchAttacksSince(apiKey, fromTimestamp = null, userId = 'global', maxPages = 20) {
    const safeFrom = fromTimestamp ? Math.max(0, parseInt(fromTimestamp, 10) - 120) : null;
    return this.fetchPaginatedUserSelection({
      apiKey,
      selection: 'attacks',
      dataKey: 'attacks',
      getTimestamp: (e) => parseInt(e.timestamp_ended || e.timestamp_started, 10) || 0,
      fromTimestamp: safeFrom,
      userId,
      maxPages
    });
  }

  /**
   * Fetches user financial, net worth, log, attack, and faction ranked war data from Torn API.
   */
  static async fetchUserData(apiKey, fromTimestamp = null, userId = 'global', attacksFromTimestamp = null) {
    if (!apiKey || apiKey === 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' || apiKey === 'YOUR_TORN_FULL_ACCESS_KEY') {
      return {
        isMock: true,
        message: 'No active Torn API Key configured for this account.',
        data: null
      };
    }

    try {
      RateLimitTracker.recordCall(null, userId);
      RateLimitTracker.recordCall(null, userId);
      RateLimitTracker.recordCall(null, userId);

      const [moneyRes, factionRes, propertiesRes, v2MoneyData] = await Promise.all([
        fetch(`https://api.torn.com/user/?selections=money,networth,basic,profile,perks,merits,jobpoints,personalstats&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        }),
        fetch(`https://api.torn.com/faction/?selections=basic,rankedwars&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        }).catch(() => null),
        fetch(`https://api.torn.com/user/?selections=properties&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        }).catch(() => null),
        this.fetchV2UserMoney(apiKey, userId).catch(() => null)
      ]);

      RateLimitTracker.recordCall(moneyRes.headers, userId);

      const moneyData = await moneyRes.json();
      const factionData = factionRes ? await factionRes.json().catch(() => null) : null;
      const propertiesData = propertiesRes ? await propertiesRes.json().catch(() => null) : null;

      if (moneyData.error) {
        throw new Error(`Torn API Error code ${moneyData.error.code}: ${moneyData.error.error}`);
      }

      const [logData, attacksData] = await Promise.all([
        this.fetchLogsSince(apiKey, fromTimestamp, userId, 15),
        this.fetchAttacksSince(apiKey, attacksFromTimestamp, userId, attacksFromTimestamp ? 10 : 20)
      ]);

      const v2Faction = v2MoneyData?.money?.faction;
      const parsedV2FactionMoney = (v2Faction && v2Faction.money !== undefined && v2Faction.money !== null)
        ? parseFloat(v2Faction.money)
        : null;

      const combined = {
        ...moneyData,
        attacks: attacksData || {},
        log: logData || {},
        faction_war_data: (factionData && !factionData.error) ? factionData : null,
        properties_data: (propertiesData && !propertiesData.error) ? (propertiesData.properties || {}) : null,
        v2_faction_money: Number.isFinite(parsedV2FactionMoney) ? parsedV2FactionMoney : null,
        player_id: moneyData.player_id
      };

      return {
        isMock: false,
        data: combined
      };
    } catch (err) {
      console.error(`Failed to fetch from Torn API for user ${userId}:`, err.message);
      throw err;
    }
  }

  /**
   * Fetches Torn API v2 /v2/user/money (non-fatal) for live faction vault money balance.
   */
  static async fetchV2UserMoney(apiKey, userId = 'global') {
    if (!apiKey) return null;

    RateLimitTracker.recordCall(null, userId);
    const res = await fetch(`https://api.torn.com/v2/user/money?key=${apiKey}`, {
      headers: { 'User-Agent': 'TornTreasury/1.0' }
    });
    RateLimitTracker.recordCall(res.headers, userId);

    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    if (!json || json.error || !json.money) return null;

    return json;
  }

  /**
   * Fetches basic profile info (player_id, name) for a Torn player ID, respecting rate limits.
   */
  static async fetchPlayerBasic(apiKey, targetPlayerId, userId = 'global') {
    const pid = parseInt(targetPlayerId, 10);
    if (!apiKey || !pid || pid <= 0) return null;

    RateLimitTracker.recordCall(null, userId);
    const res = await fetch(`https://api.torn.com/user/${pid}?selections=basic&key=${apiKey}`, {
      headers: { 'User-Agent': 'TornTreasury/1.0' }
    });
    RateLimitTracker.recordCall(res.headers, userId);

    const json = await res.json();
    if (json.error || !json.name) return null;

    return {
      player_id: parseInt(json.player_id, 10) || pid,
      player_name: String(json.name)
    };
  }

  /**
   * Fetches Torn City's global property type catalog (`torn/?selections=properties`).
   */
  static async fetchPropertyCatalog(apiKey, userId = 'global') {
    if (!apiKey) return [];

    RateLimitTracker.recordCall(null, userId);
    const res = await fetch(`https://api.torn.com/torn/?selections=properties&key=${apiKey}`, {
      headers: { 'User-Agent': 'TornTreasury/1.0' }
    });
    RateLimitTracker.recordCall(res.headers, userId);

    const json = await res.json();
    if (json.error || !json.properties) return [];

    const list = [];
    for (const [idStr, prop] of Object.entries(json.properties)) {
      const typeId = parseInt(idStr, 10);
      if (!isNaN(typeId) && prop?.name) {
        list.push({
          property_type: typeId,
          name: String(prop.name),
          cost: parseFloat(prop.cost) || 0,
          happy: parseInt(prop.happy, 10) || 0,
          base_upkeep: parseFloat(prop.upkeep) || 0
        });
      }
    }
    return list;
  }

  /**
   * Fetches Torn City's global live bank base APR rates (`torn/?selections=bank`).
   */
  static async fetchBankRates(apiKey, userId = 'global') {
    if (!apiKey) return null;

    RateLimitTracker.recordCall(null, userId);
    const res = await fetch(`https://api.torn.com/torn/?selections=bank&key=${apiKey}`, {
      headers: { 'User-Agent': 'TornTreasury/1.0' }
    });
    RateLimitTracker.recordCall(res.headers, userId);

    const json = await res.json();
    if (json.error || !json.bank) return null;

    const normalized = {};
    for (const key of ['1w', '2w', '1m', '2m', '3m']) {
      const val = parseFloat(json.bank[key]);
      if (!isNaN(val) && val > 0) {
        normalized[key] = val;
      }
    }
    return Object.keys(normalized).length > 0 ? normalized : null;
  }

  /**
   * Fetches user stock holdings to detect Torn City Investments (TCI, id 2) benefit block (+10% bank interest).
   */
  static async fetchUserTciStatus(apiKey, userId = 'global') {
    if (!apiKey) return null;

    RateLimitTracker.recordCall(null, userId);
    const res = await fetch(`https://api.torn.com/user/?selections=stocks&key=${apiKey}`, {
      headers: { 'User-Agent': 'TornTreasury/1.0' }
    });
    RateLimitTracker.recordCall(res.headers, userId);

    const json = await res.json();
    if (json.error || !json.stocks) return null;

    const tci = json.stocks['2'] || json.stocks[2] ||
      Object.values(json.stocks).find((s) => s && (s.stock_id === 2 || String(s.acronym || '').toUpperCase() === 'TCI'));
    if (!tci) return false;

    const shares = parseFloat(tci.total_shares || 0) || 0;
    const reqShares = parseFloat(tci.benefit?.requirement || 1500000) || 1500000;
    const hasBlock = shares >= reqShares && Boolean(tci.benefit?.ready !== 0 || shares >= reqShares);
    return hasBlock;
  }

  /**
   * Fetches user Bank Interest merit level (0..10, each merit adds +5% multiplicative bonus).
   */
  static async fetchUserBankMerits(apiKey, userId = 'global') {
    if (!apiKey) return null;

    RateLimitTracker.recordCall(null, userId);
    const res = await fetch(`https://api.torn.com/user/?selections=merits&key=${apiKey}`, {
      headers: { 'User-Agent': 'TornTreasury/1.0' }
    });
    RateLimitTracker.recordCall(res.headers, userId);

    const json = await res.json();
    if (json.error || !json.merits) return null;

    return Math.min(10, Math.max(0, parseInt(json.merits['Bank Interest'], 10) || 0));
  }

  /**
   * Fetches Torn City's full global item catalog in 1 API call (`torn/?selections=items`).
   * Used strictly once per day (after Torn's ~03:15 TCT MV rollover).
   */
  static async fetchGlobalItemCatalog(apiKey, userId = 'global') {
    if (!apiKey) return [];

    RateLimitTracker.recordCall(null, userId);
    const res = await fetch(`https://api.torn.com/torn/?selections=items&key=${apiKey}`, {
      headers: { 'User-Agent': 'TornTreasury/1.0' }
    });
    RateLimitTracker.recordCall(res.headers, userId);

    if (!res.ok) {
      throw new Error(`Torn items HTTP ${res.status}`);
    }

    const json = await res.json();
    if (json.error) {
      throw new Error(`Torn API Error code ${json.error.code}: ${json.error.error}`);
    }

    const rawItems = json.items;
    if (!rawItems || typeof rawItems !== 'object') return [];

    const entries = Array.isArray(rawItems)
      ? rawItems.map((item) => [item?.id, item])
      : Object.entries(rawItems);

    const parsed = [];
    for (const [idKey, item] of entries) {
      const itemId = parseInt(item?.id ?? idKey, 10);
      if (!Number.isFinite(itemId) || itemId <= 0 || !item?.name) continue;

      // Support both v1 flat fields and v2 nested value object
      const mv = item.market_value !== undefined
        ? Number(item.market_value)
        : Number(item.value?.market_price ?? 0);
      const buyPrice = item.buy_price !== undefined
        ? Number(item.buy_price)
        : Number(item.value?.buy_price ?? 0);
      const sellPrice = item.sell_price !== undefined
        ? Number(item.sell_price)
        : Number(item.value?.sell_price ?? 0);

      let isTradeable = true;
      if (item.tradeable !== undefined) {
        isTradeable = Boolean(Number(item.tradeable) || item.tradeable === true);
      } else if (item.is_tradable !== undefined) {
        isTradeable = Boolean(item.is_tradable);
      }

      parsed.push({
        item_id: itemId,
        name: String(item.name),
        category: String(item.type || item.category || 'Other'),
        buy_price: Number.isFinite(buyPrice) ? Math.max(0, Math.round(buyPrice)) : 0,
        sell_price: Number.isFinite(sellPrice) ? Math.max(0, Math.round(sellPrice)) : 0,
        market_value: Number.isFinite(mv) ? Math.max(0, Math.round(mv)) : 0,
        is_tradeable: isTradeable
      });
    }

    // Sanity guard: refuse partial/empty payloads so we never wipe out catalog pricing
    if (parsed.length < 100) {
      return [];
    }
    return parsed;
  }

  /**
   * Fetches the authenticated user's live held inventory via Torn API v2 `/v2/user/inventory`.
   * Because v2 requires one category (`cat`) per request, iterates categories in small paced batches
   * and aggregates unique-UID stacks (weapons/armor) by `item_id`.
   */
  static async fetchUserInventory(apiKey, userId = 'global', categories = []) {
    if (!apiKey) {
      throw new Error('No Torn API Key configured for this account.');
    }

    const catList = Array.isArray(categories) && categories.length > 0
      ? categories.filter((c) => c && c !== 'Unused')
      : [
          'Alcohol', 'Artifact', 'Book', 'Booster', 'Candy', 'Car',
          'Clothing', 'Collectible', 'Defensive', 'Drug', 'Energy Drink',
          'Enhancer', 'Flower', 'Jewelry', 'Material', 'Medical', 'Melee',
          'Other', 'Plushie', 'Primary', 'Secondary', 'Special',
          'Supply Pack', 'Temporary', 'Tool'
        ];

    const FATAL_CODES = new Set([1, 2, 10, 13, 16, 18]);
    const aggregated = new Map();
    let categoriesFetched = 0;

    const fetchCategory = async (cat) => {
      const limit = 100;
      const maxPages = 5;
      let offset = 0;

      for (let page = 0; page < maxPages; page++) {
        let rl = RateLimitTracker.getStatus(userId);
        if (rl.remaining <= 10) {
          const waitMs = Math.min(15, Math.max(2, rl.reset_in_seconds || 5)) * 1000;
          await new Promise((r) => setTimeout(r, waitMs));
        }

        const url = `https://api.torn.com/v2/user/inventory?cat=${encodeURIComponent(cat)}&limit=${limit}&offset=${offset}&key=${apiKey}`;
        RateLimitTracker.recordCall(null, userId);
        const res = await fetch(url, { headers: { 'User-Agent': 'TornTreasury/1.0' } });
        RateLimitTracker.recordCall(res.headers, userId);

        const json = await res.json().catch(() => null);
        if (!json) break;

        if (json.error) {
          const code = parseInt(json.error.code, 10);
          if (FATAL_CODES.has(code)) {
            throw new Error(`Torn API Error code ${code}: ${json.error.error}`);
          }
          // Code 21 = incorrect/unsupported category on v2 inventory; skip gracefully
          if (code === 21) return false;
          // Rate limit hit (code 5) -> wait once and stop this category rather than crashing the whole fetch
          if (code === 5) {
            await new Promise((r) => setTimeout(r, 2000));
            return false;
          }
          return false;
        }

        const list = Array.isArray(json.inventory?.items)
          ? json.inventory.items
          : (Array.isArray(json.inventory) ? json.inventory : []);
        for (const entry of list) {
          const itemId = parseInt(entry?.id ?? entry?.item_id, 10);
          if (!Number.isFinite(itemId) || itemId <= 0) continue;

          const qty = Math.max(1, parseInt(entry?.amount ?? entry?.quantity ?? 1, 10) || 1);
          const isEquipped = Boolean(entry?.equipped);
          const isFactionOwned = Boolean(entry?.faction_owned);

          const prev = aggregated.get(itemId) || {
            item_id: itemId,
            qty: 0,
            equipped_qty: 0,
            faction_owned_qty: 0,
            name: entry?.name ? String(entry.name) : null,
            category: entry?.type ? String(entry.type) : String(cat)
          };
          prev.qty += qty;
          if (isEquipped) prev.equipped_qty += qty;
          if (isFactionOwned) prev.faction_owned_qty += qty;
          if (!prev.name && entry?.name) prev.name = String(entry.name);
          aggregated.set(itemId, prev);
        }

        const hasNextLink = Boolean(json._metadata?.links?.next);
        if (list.length < limit && !hasNextLink) break;
        offset += limit;
      }

      return true;
    };

    // Fetch in small batches of 3 categories to stay responsive and polite to Torn's API rate limit
    const batchSize = 3;
    for (let i = 0; i < catList.length; i += batchSize) {
      const slice = catList.slice(i, i + batchSize);
      const results = await Promise.all(slice.map((cat) => fetchCategory(cat)));
      for (const ok of results) {
        if (ok) categoriesFetched++;
      }
      if (i + batchSize < catList.length) {
        await new Promise((r) => setTimeout(r, 120));
      }
    }

    return {
      items: Array.from(aggregated.values()),
      categories_fetched: categoriesFetched,
      fetched_at: Math.floor(Date.now() / 1000)
    };
  }
}

module.exports = TornApiService;
