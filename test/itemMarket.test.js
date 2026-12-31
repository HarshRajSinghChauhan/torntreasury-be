const test = require('node:test');
const assert = require('node:assert/strict');

const {
  getItemInfo,
  hydrateItemCatalogOverlay,
  getKnownItemCategories
} = require('../src/config/tornItemsCatalog');
const TornApiService = require('../src/services/tornApi.service');
const ItemMarketService = require('../src/services/itemMarket.service');
const itemMarketRepo = require('../src/repositories/itemMarket.repository');
const bankService = require('../src/services/bank.service');
const bankRepo = require('../src/repositories/bank.repository');
const budgetRepo = require('../src/repositories/budget.repository');
const wealthRepo = require('../src/repositories/wealth.repository');
const {
  evaluateSellVsHold,
  sanitizeSellAdvisorPrefs
} = require('../src/utils/sellAdvisor');

test('getTargetMvDate flips cleanly at 03:15 TCT', () => {
  assert.equal(ItemMarketService.getTargetMvDate(new Date('2026-12-28T00:00:00Z')), '2026-12-27');
  assert.equal(ItemMarketService.getTargetMvDate(new Date('2026-12-28T03:14:59Z')), '2026-12-27');
  assert.equal(ItemMarketService.getTargetMvDate(new Date('2026-12-28T03:15:00Z')), '2026-12-28');
  assert.equal(ItemMarketService.getTargetMvDate(new Date('2026-12-28T23:59:59Z')), '2026-12-28');
});

test('hydrateItemCatalogOverlay updates synchronous getItemInfo and excludes Unused category', () => {
  hydrateItemCatalogOverlay([
    {
      item_id: 206,
      name: 'Xanax',
      category: 'Drug',
      market_value: 850000,
      buy_price: 0,
      sell_price: 825000,
      is_tradeable: true,
      zero_mv_since: null,
      mv_date: '2026-12-28'
    },
    {
      item_id: 794,
      name: 'Lock Picking Kit',
      category: 'Special',
      market_value: 0,
      buy_price: 0,
      sell_price: 0,
      is_tradeable: false,
      zero_mv_since: '2026-11-20',
      mv_date: '2026-12-28'
    },
    {
      item_id: 99999,
      name: 'Test Bound Relic',
      category: 'Collectible',
      market_value: 500000,
      buy_price: 0,
      sell_price: 0,
      is_tradeable: false,
      zero_mv_since: null,
      mv_date: '2026-12-28'
    }
  ]);

  const xan = getItemInfo(206);
  assert.equal(xan.market_value, 850000);
  assert.equal(xan.mv_date, '2026-12-28');
  assert.equal(xan.is_tradeable, true);

  const lpk = getItemInfo(794);
  assert.equal(lpk.is_tradeable, false);
  assert.equal(lpk.zero_mv_since, '2026-11-20');

  const cats = getKnownItemCategories();
  assert.ok(cats.includes('Plushie'));
  assert.ok(cats.includes('Flower'));
  assert.ok(cats.includes('Drug'));
  assert.ok(!cats.includes('Unused'));
});

test('getInventoryOverview computes Total = Liquidatable + Locked with auto-locked untradeables and clamped locks', async () => {
  const backups = [];
  const stub = (obj, key, fn) => {
    backups.push([obj, key, obj[key]]);
    obj[key] = fn;
  };

  try {
    stub(itemMarketRepo, 'getAllCatalogRows', async () => [
      { item_id: 206, name: 'Xanax', category: 'Drug', market_value: 826583, buy_price: 0, sell_price: 825000, is_tradeable: true, zero_mv_since: null, mv_date: '2026-12-28' },
      { item_id: 853, name: 'Cemetery Key', category: 'Tool', market_value: 2511415, buy_price: 0, sell_price: 0, is_tradeable: true, zero_mv_since: null, mv_date: '2026-12-28' },
      { item_id: 794, name: 'Lock Picking Kit', category: 'Special', market_value: 0, buy_price: 0, sell_price: 0, is_tradeable: false, zero_mv_since: '2026-11-20', mv_date: '2026-12-28' },
      { item_id: 99999, name: 'Test Bound Relic', category: 'Collectible', market_value: 500000, buy_price: 0, sell_price: 0, is_tradeable: false, zero_mv_since: null, mv_date: '2026-12-28' }
    ]);
    stub(itemMarketRepo, 'getUserInventorySnapshot', async () => ({
      items_payload: [
        { item_id: 206, qty: 20, equipped_qty: 0 },
        { item_id: 853, qty: 1, equipped_qty: 0 },
        { item_id: 794, qty: 1, equipped_qty: 0 },
        { item_id: 99999, qty: 2, equipped_qty: 0 }
      ],
      categories_fetched: 25,
      fetched_at: 1798450000
    }));
    stub(itemMarketRepo, 'getUserInventoryLocks', async () => ({
      206: 5,
      853: 99 // exceeds held qty 1 -> must clamp to 1
    }));
    stub(itemMarketRepo, 'getUserInventorySettings', async () => ({
      default_trade_pct: 98,
      market_fee_pct: 5,
      category_trade_pcts: { Drug: 101 }
    }));
    stub(itemMarketRepo, 'getLatestMvMeta', async () => ({
      total_items: 1509,
      non_zero_items: 938,
      untradeable_items: 100,
      latest_mv_date: '2026-12-28',
      updated_at: null
    }));
    stub(itemMarketRepo, 'getBatchMvChanges', async () => new Map());

    await ItemMarketService.ensureCatalogLoaded(true);
    const ov = await ItemMarketService.getInventoryOverview('user-1');

    const expectedTotal = 20 * 826583 + 2511415 + 2 * 500000;
    const expectedLocked = 5 * 826583 + 2511415 + 2 * 500000;
    const expectedLiq = 15 * 826583;

    assert.equal(ov.summary.total_value, expectedTotal);
    assert.equal(ov.summary.locked_value, expectedLocked);
    assert.equal(ov.summary.liquidatable_value, expectedLiq);
    assert.equal(ov.summary.total_value, ov.summary.locked_value + ov.summary.liquidatable_value);
    assert.equal(ov.summary.untradeable_count, 2);

    const relic = ov.items.find((i) => i.item_id === 99999);
    assert.equal(relic.lock_reason, 'untradeable');
    assert.equal(relic.effective_locked_qty, 2);
    assert.equal(relic.sellable_qty, 0);

    const key = ov.items.find((i) => i.item_id === 853);
    assert.equal(key.lock_reason, 'manual');
    assert.equal(key.effective_locked_qty, 1);
    assert.equal(key.sellable_qty, 0);

    const xan = ov.items.find((i) => i.item_id === 206);
    assert.equal(xan.lock_reason, 'manual');
    assert.equal(xan.effective_locked_qty, 5);
    assert.equal(xan.sellable_qty, 15);
    assert.equal(xan.liquidatable_value, 15 * 826583);
  } finally {
    for (const [obj, key, orig] of backups.reverse()) obj[key] = orig;
  }
});

test('refreshDailyMvIfNeeded hits Torn API only once per day', async () => {
  const backups = [];
  const stub = (obj, key, fn) => {
    backups.push([obj, key, obj[key]]);
    obj[key] = fn;
  };

  try {
    let apiCalls = 0;
    let upsertCalls = 0;
    const target = ItemMarketService.getTargetMvDate();
    const fakeCatalog = Array.from({ length: 120 }, (_, i) => ({
      item_id: i + 1,
      name: `Item ${i + 1}`,
      category: 'Other',
      buy_price: 0,
      sell_price: 0,
      market_value: i < 80 ? 1000 : 0,
      is_tradeable: i % 10 !== 0
    }));

    // Force DB meta to appear stale once by clearing hydrated state via older mv_date
    stub(itemMarketRepo, 'getAllCatalogRows', async () => []);
    await ItemMarketService.ensureCatalogLoaded(true);

    stub(itemMarketRepo, 'getLatestMvMeta', async () => ({
      total_items: 0,
      non_zero_items: 0,
      untradeable_items: 0,
      latest_mv_date: null,
      updated_at: null
    }));
    stub(TornApiService, 'fetchGlobalItemCatalog', async () => {
      apiCalls++;
      return fakeCatalog;
    });
    stub(itemMarketRepo, 'upsertGlobalCatalogAndHistory', async (_items, mvDate) => {
      upsertCalls++;
      assert.equal(mvDate, target);
      return { catalogCount: fakeCatalog.length, historyCount: 80 };
    });

    const first = await ItemMarketService.refreshDailyMvIfNeeded([{ id: 'u1', apiKey: 'VALID_KEY' }]);
    assert.equal(first.status, 'updated');
    assert.equal(first.fetched, true);

    const second = await ItemMarketService.refreshDailyMvIfNeeded([{ id: 'u1', apiKey: 'VALID_KEY' }]);
    assert.equal(second.status, 'fresh');
    assert.equal(second.fetched, false);

    assert.equal(apiCalls, 1);
    assert.equal(upsertCalls, 1);
  } finally {
    for (const [obj, key, orig] of backups.reverse()) obj[key] = orig;
  }
});

test('fetchGlobalItemCatalog parses v1 & v2 shapes and rejects partial payloads', async () => {
  const originalFetch = global.fetch;
  try {
    // Reject partial (< 100 items)
    global.fetch = async () => ({
      ok: true,
      headers: new Headers(),
      json: async () => ({ items: { '1': { name: 'Hammer', type: 'Melee', market_value: 50, tradeable: 1 } } })
    });
    const partial = await TornApiService.fetchGlobalItemCatalog('VALID_KEY', 't');
    assert.equal(partial.length, 0);

    // Full v1 map with tradeable 0/1
    const v1Map = {};
    for (let i = 1; i <= 110; i++) {
      v1Map[String(i)] = {
        name: `Item ${i}`,
        type: 'Other',
        buy_price: 10,
        sell_price: 5,
        market_value: i * 100,
        tradeable: i === 5 ? 0 : 1
      };
    }
    global.fetch = async () => ({
      ok: true,
      headers: new Headers(),
      json: async () => ({ items: v1Map })
    });
    const parsedV1 = await TornApiService.fetchGlobalItemCatalog('VALID_KEY', 't');
    assert.equal(parsedV1.length, 110);
    assert.equal(parsedV1.find((x) => x.item_id === 5).is_tradeable, false);
    assert.equal(parsedV1.find((x) => x.item_id === 6).is_tradeable, true);
    assert.equal(parsedV1.find((x) => x.item_id === 6).market_value, 600);
  } finally {
    global.fetch = originalFetch;
  }
});

test('fetchUserInventory parses nested v2 inventory.items, tracks faction_owned, skips error 21, and fails on error 16', async () => {
  const originalFetch = global.fetch;
  try {
    global.fetch = async (url) => {
      if (url.includes('cat=InvalidCat')) {
        return { ok: true, headers: new Headers(), json: async () => ({ error: { code: 21, error: 'Incorrect category' } }) };
      }
      if (url.includes('cat=Primary')) {
        return {
          ok: true,
          headers: new Headers(),
          json: async () => ({
            inventory: {
              items: [
                { id: 399, name: 'ArmaLite M-15A4', type: 'Primary', amount: 1, equipped: true, faction_owned: true },
                { id: 399, name: 'ArmaLite M-15A4', type: 'Primary', amount: 1, equipped: false, faction_owned: false }
              ],
              timestamp: 1798451998
            },
            _metadata: { links: { prev: null, next: null }, total: 2 }
          })
        };
      }
      return {
        ok: true,
        headers: new Headers(),
        json: async () => ({
          inventory: {
            items: [{ id: 206, name: 'Xanax', type: 'Drug', amount: 25, equipped: false, faction_owned: false }],
            timestamp: 1798451998
          },
          _metadata: { links: { prev: null, next: null }, total: 1 }
        })
      };
    };

    const inv = await TornApiService.fetchUserInventory('VALID_KEY', 'u-inv', ['InvalidCat', 'Primary', 'Drug']);
    assert.equal(inv.categories_fetched, 2);
    const arma = inv.items.find((i) => i.item_id === 399);
    assert.equal(arma.qty, 2);
    assert.equal(arma.equipped_qty, 1);
    assert.equal(arma.faction_owned_qty, 1);
    const xan = inv.items.find((i) => i.item_id === 206);
    assert.equal(xan.qty, 25);
    assert.equal(xan.faction_owned_qty, 0);

    global.fetch = async () => ({
      ok: true,
      headers: new Headers(),
      json: async () => ({ error: { code: 16, error: 'Access level of this key is not high enough' } })
    });
    await assert.rejects(
      () => TornApiService.fetchUserInventory('LIMITED_KEY', 'u-inv2', ['Drug']),
      /code 16/i
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('toDateOnlyString preserves local calendar date without UTC shift', () => {
  const localMidnight = new Date(2026, 11, 28, 0, 0, 0);
  assert.equal(itemMarketRepo.toDateOnlyString(localMidnight), '2026-12-28');
  assert.equal(itemMarketRepo.toDateOnlyString('2026-12-28'), '2026-12-28');
  assert.equal(itemMarketRepo.toDateOnlyString(null), null);
});

test('updateItemLock blocks manual lock mutations on untradeable items', async () => {
  const backups = [];
  const stub = (obj, key, fn) => {
    backups.push([obj, key, obj[key]]);
    obj[key] = fn;
  };
  try {
    stub(itemMarketRepo, 'getAllCatalogRows', async () => [
      { item_id: 794, name: 'Lock Picking Kit', category: 'Special', market_value: 0, buy_price: 0, sell_price: 0, is_tradeable: false, zero_mv_since: '2026-11-20', mv_date: '2026-12-28' }
    ]);
    await ItemMarketService.ensureCatalogLoaded(true);
    await assert.rejects(
      () => ItemMarketService.updateItemLock('user-1', 794, 1),
      /Untradeable/i
    );
  } finally {
    for (const [obj, key, orig] of backups.reverse()) obj[key] = orig;
  }
});

test('getInventoryOverview attaches 7d/30d MV changes and getItemPriceHistory computes stats', async () => {
  const backups = [];
  const stub = (obj, key, fn) => {
    backups.push([obj, key, obj[key]]);
    obj[key] = fn;
  };
  try {
    stub(itemMarketRepo, 'getAllCatalogRows', async () => [
      { item_id: 206, name: 'Xanax', category: 'Drug', market_value: 880000, buy_price: 0, sell_price: 825000, is_tradeable: true, zero_mv_since: null, mv_date: '2026-12-30' }
    ]);
    stub(itemMarketRepo, 'getUserInventorySnapshot', async () => ({
      items_payload: [{ item_id: 206, qty: 10, equipped_qty: 0 }],
      categories_fetched: 25,
      fetched_at: 1798620000
    }));
    stub(itemMarketRepo, 'getUserInventoryLocks', async () => ({}));
    stub(itemMarketRepo, 'getUserInventorySettings', async () => ({ default_trade_pct: 98, market_fee_pct: 5, category_trade_pcts: {} }));
    stub(itemMarketRepo, 'getLatestMvMeta', async () => ({ total_items: 1, non_zero_items: 1, untradeable_items: 0, latest_mv_date: '2026-12-30', updated_at: null }));
    stub(itemMarketRepo, 'getBatchMvChanges', async () => new Map([
      [206, { mv_7d: 800000, date_7d: '2026-12-23', mv_30d: 880000, date_30d: '2026-12-01' }]
    ]));
    stub(itemMarketRepo, 'getItemPriceHistory', async () => [
      { price_date: '2026-12-28', market_value: 800000 },
      { price_date: '2026-12-29', market_value: 860000 },
      { price_date: '2026-12-30', market_value: 880000 }
    ]);

    await ItemMarketService.ensureCatalogLoaded(true);
    const ov = await ItemMarketService.getInventoryOverview('user-1');
    const xan = ov.items[0];
    assert.equal(xan.mv_change_7d_pct, 10);
    assert.equal(xan.mv_change_30d_pct, 0);
    assert.equal(xan.mv_7d_date, '2026-12-23');

    const hist = await ItemMarketService.getItemPriceHistory(206, 30);
    assert.equal(hist.name, 'Xanax');
    assert.equal(hist.stats.high, 880000);
    assert.equal(hist.stats.low, 800000);
    assert.equal(hist.stats.change_abs, 80000);
    assert.equal(hist.stats.change_pct, 10);
    assert.equal(hist.stats.points, 3);
  } finally {
    for (const [obj, key, orig] of backups.reverse()) obj[key] = orig;
  }
});

test('evaluateSellVsHold honors bank maturity delay (D), recovery time (T), live rate (r), and $2B/$3B cap', () => {
  const mkBank = (overrides = {}) => ({
    has_active_investment: true,
    active_term_key: '1w',
    preferred_term: '1w',
    weeks_until_maturity: 6,
    bank_cap: 2000000000,
    bank_headroom: 1770000000,
    is_at_bank_cap: false,
    terms: {
      '1w': { key: '1w', days: 7, effective_apr_pct: 52.1429, term_rate_pct: 1.0, weekly_rate_pct: 1.0 },
      '3m': { key: '3m', days: 90, effective_apr_pct: 70.0, term_rate_pct: 17.26, weekly_rate_pct: 1.3425 }
    },
    ...overrides
  });

  // 1) Exact user example: $9M now -> $10M target in T=12w, D=6w, r=1%/wk => bank earns 6w = $9.54M => HOLD
  const ex = evaluateSellVsHold({
    item: { item_id: 100, category: 'Other', market_value: 9000000, sellable_qty: 1, is_tradeable: true, mv_history_days: 30 },
    bankContext: mkBank(),
    prefs: { bank_term: '1w', target_anchor: '30d_median', default_recovery_weeks: 12, sell_channel: 'trade', item_overrides: { '100': { target_price: 10000000 } } },
    defaultTradePct: 100
  });
  assert.equal(ex.verdict, 'hold');
  assert.equal(ex.reason_code, 'recovery_wins');
  assert.equal(ex.earning_weeks, 6);
  assert.equal(ex.bank_value_total, 9540000);
  assert.equal(ex.hold_advantage_total, 460000);
  assert.equal(ex.break_even_weeks, 17.1);

  // 2) T <= D with recovery upside => HOLD (cash sits idle until maturity)
  const beforeMat = evaluateSellVsHold({
    item: { item_id: 101, category: 'Other', market_value: 9000000, sellable_qty: 1, is_tradeable: true, mv_history_days: 30 },
    bankContext: mkBank({ weeks_until_maturity: 6 }),
    prefs: { bank_term: '1w', target_anchor: '30d_median', default_recovery_weeks: 5, sell_channel: 'trade', item_overrides: { '101': { target_price: 9200000 } } },
    defaultTradePct: 100
  });
  assert.equal(beforeMat.verdict, 'hold');
  assert.equal(beforeMat.reason_code, 'before_maturity');
  assert.equal(beforeMat.bank_value_total, 9000000);

  // 3) Ready now (D=0), T=12w, r=1%/wk: $9M * (1 + 0.12) = $10.08M > $10M => SELL
  const readySell = evaluateSellVsHold({
    item: { item_id: 102, category: 'Other', market_value: 9000000, sellable_qty: 1, is_tradeable: true, mv_history_days: 30 },
    bankContext: mkBank({ weeks_until_maturity: 0 }),
    prefs: { bank_term: '1w', target_anchor: '30d_median', default_recovery_weeks: 12, sell_channel: 'trade', item_overrides: { '102': { target_price: 10000000 } } },
    defaultTradePct: 100
  });
  assert.equal(readySell.verdict, 'sell');
  assert.equal(readySell.reason_code, 'bank_wins');
  assert.equal(readySell.bank_value_total, 10080000);
  assert.equal(readySell.sell_advantage_total, 80000);

  // 4) Already at/above target even when T <= D => SELL
  const atHigh = evaluateSellVsHold({
    item: { item_id: 103, category: 'Other', market_value: 10500000, sellable_qty: 1, is_tradeable: true, mv_history_days: 30 },
    bankContext: mkBank({ weeks_until_maturity: 6 }),
    prefs: { bank_term: '1w', target_anchor: '30d_median', default_recovery_weeks: 4, sell_channel: 'trade', item_overrides: { '103': { target_price: 10000000 } } },
    defaultTradePct: 100
  });
  assert.equal(atHigh.verdict, 'sell');
  assert.equal(atHigh.reason_code, 'above_target');
  assert.equal(atHigh.break_even_weeks, 0);

  // 5) Bank cap reached ($2B or $3B) => HOLD because overflow earns 0%
  const capped = evaluateSellVsHold({
    item: { item_id: 104, category: 'Other', market_value: 9000000, sellable_qty: 1, is_tradeable: true, mv_history_days: 30 },
    bankContext: mkBank({ weeks_until_maturity: 0, bank_headroom: 0, is_at_bank_cap: true }),
    prefs: { bank_term: '1w', target_anchor: '30d_median', default_recovery_weeks: 20, sell_channel: 'trade', item_overrides: { '104': { target_price: 9200000 } } },
    defaultTradePct: 100
  });
  assert.equal(capped.verdict, 'hold');
  assert.equal(capped.reason_code, 'at_bank_cap');

  // 6) Partial bank cap headroom flips borderline SELL into HOLD
  const partialCap = evaluateSellVsHold({
    item: { item_id: 105, category: 'Other', market_value: 9000000, sellable_qty: 1, is_tradeable: true, mv_history_days: 30 },
    bankContext: mkBank({ weeks_until_maturity: 0, bank_headroom: 4000000, is_at_bank_cap: false }),
    prefs: { bank_term: '1w', target_anchor: '30d_median', default_recovery_weeks: 12, sell_channel: 'trade', item_overrides: { '105': { target_price: 9600000 } } },
    defaultTradePct: 100
  });
  // Only $4M earns 12% ($480k); $5M earns $0 => $9.48M <= $9.6M => HOLD
  assert.equal(partialCap.verdict, 'hold');
  assert.equal(partialCap.reason_code, 'cap_limited_hold');
  assert.equal(partialCap.bank_value_total, 9480000);

  // 7) Live Book of Carols scenario
  const carol = evaluateSellVsHold({
    item: { item_id: 561, category: 'Other', market_value: 12160900, sellable_qty: 1, is_tradeable: true, mv_30d_median: 17524621, mv_30d_high: 22347909, mv_history_days: 30 },
    bankContext: mkBank({
      weeks_until_maturity: 0.23,
      terms: { '1w': { key: '1w', days: 7, effective_apr_pct: 53.766, term_rate_pct: 1.0311, weekly_rate_pct: 1.0311 } }
    }),
    prefs: { bank_term: '1w', target_anchor: '30d_median', default_recovery_weeks: 12, sell_channel: 'trade', item_overrides: { '561': { target_price: 22000000 } } },
    defaultTradePct: 98
  });
  assert.equal(carol.verdict, 'hold');
  assert.ok(carol.hold_advantage_total > 7500000);
});

test('sanitizeSellAdvisorPrefs validates terms, anchors, recovery weeks, and overrides', () => {
  const cleaned = sanitizeSellAdvisorPrefs({
    bank_term: 'invalid',
    target_anchor: '30d_high',
    default_recovery_weeks: 200,
    sell_channel: 'market',
    item_overrides: {
      '561': { target_price: 22000000.4, recovery_weeks: 16.24 },
      'bad': { target_price: 100 },
      '206': { target_price: -5, recovery_weeks: 0 }
    }
  });
  assert.equal(cleaned.bank_term, 'auto');
  assert.equal(cleaned.target_anchor, '30d_high');
  assert.equal(cleaned.default_recovery_weeks, 104);
  assert.equal(cleaned.sell_channel, 'market');
  assert.deepEqual(cleaned.item_overrides, {
    '561': { target_price: 22000000, recovery_weeks: 16.2 }
  });
});

test('getInventoryOverview includes bank_context and server-evaluated sell_advice', async () => {
  const backups = [];
  const stub = (obj, key, fn) => {
    backups.push([obj, key, obj[key]]);
    obj[key] = fn;
  };
  try {
    stub(itemMarketRepo, 'getAllCatalogRows', async () => [
      { item_id: 561, name: 'Book of Carols', category: 'Special', market_value: 12160900, buy_price: 0, sell_price: 0, is_tradeable: true, zero_mv_since: null, mv_date: '2026-12-31' }
    ]);
    stub(itemMarketRepo, 'getUserInventorySnapshot', async () => ({
      items_payload: [{ item_id: 561, qty: 1, equipped_qty: 0 }],
      categories_fetched: 25,
      fetched_at: 1798696213
    }));
    stub(itemMarketRepo, 'getUserInventoryLocks', async () => ({}));
    stub(itemMarketRepo, 'getUserInventorySettings', async () => ({
      default_trade_pct: 98,
      market_fee_pct: 5,
      category_trade_pcts: {},
      sell_advisor_prefs: {
        bank_term: '1w',
        target_anchor: '30d_high',
        default_recovery_weeks: 12,
        sell_channel: 'trade',
        item_overrides: {}
      }
    }));
    stub(itemMarketRepo, 'getLatestMvMeta', async () => ({
      total_items: 1518,
      non_zero_items: 946,
      untradeable_items: 100,
      latest_mv_date: '2026-12-31',
      earliest_history_date: '2026-12-01',
      updated_at: null
    }));
    stub(itemMarketRepo, 'getBatchMvChanges', async () => new Map([
      [561, { mv_7d: 13496639, date_7d: '2026-12-24', mv_30d: 15507165, date_30d: '2026-12-01', mv_30d_median: 17524621, mv_30d_high: 22347909, date_30d_high: '2026-12-15', mv_30d_low: 12160900, mv_pre_dip_median: 19456935, mv_history_days: 30 }]
    ]));
    stub(bankService, 'getActiveInvestment', async () => ({
      principal: 227986749,
      total_at_maturity: 230289415,
      duration_days: 7,
      interest_rate: 1.01,
      maturity_timestamp: 1798840890,
      remaining_seconds: 141696
    }));
    stub(budgetRepo, 'getSettings', async () => ({
      bank_base_rates: { '1w': 37.08, '2w': 38.04, '1m': 44.61, '2m': 41.96, '3m': 48.97 },
      bank_merits: 9,
      has_tci_stock: false,
      bank_cap: 2000000000,
      bank_term_preference: '1w'
    }));
    stub(bankRepo, 'getInvestmentHistory', async () => []);
    stub(wealthRepo, 'getLatestSnapshot', async () => ({ city_bank: 230289415 }));

    await ItemMarketService.ensureCatalogLoaded(true);
    const ov = await ItemMarketService.getInventoryOverview('user-1');

    assert.equal(ov.mv_meta.earliest_history_date, '2026-12-01');
    assert.equal(ov.bank_context.has_active_investment, true);
    assert.equal(ov.bank_context.bank_cap, 2000000000);
    assert.equal(ov.bank_context.bank_merits, 9);
    assert.ok(ov.bank_context.terms['1w'].weekly_rate_pct > 1.03);
    assert.equal(ov.items[0].sell_advice.verdict, 'hold');
    assert.equal(ov.items[0].sell_advice.target_mv, 22347909);
    assert.equal(ov.items[0].sell_advice.target_source, '30d_high');
  } finally {
    for (const [obj, key, orig] of backups.reverse()) obj[key] = orig;
  }
});
