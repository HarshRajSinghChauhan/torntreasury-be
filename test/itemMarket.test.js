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
