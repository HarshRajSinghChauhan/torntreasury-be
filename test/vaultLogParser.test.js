const test = require('node:test');
const assert = require('node:assert/strict');

const { parseVaultLogEntry } = require('../src/utils/vaultLogParser');
const TornApiService = require('../src/services/tornApi.service');

test('parseVaultLogEntry handles 6726 Faction deposit money', () => {
  const ev = parseVaultLogEntry({
    logId: 'uHEFy6OO1r4pYzvnqK8E',
    timestamp: 1796991011,
    logCode: 6726,
    title: 'Faction deposit money',
    data: { faction: 53847, money_deposited: 3800000 }
  });
  assert.deepEqual(ev, {
    log_id: 'vault_uHEFy6OO1r4pYzvnqK8E',
    timestamp: 1796991011,
    action_type: 'deposit',
    amount: 3800000,
    balance_after: null
  });
});

test('parseVaultLogEntry ignores 6727 Faction deposit points', () => {
  const ev = parseVaultLogEntry({
    logId: 'pts123',
    timestamp: 1797000000,
    logCode: 6727,
    title: 'Faction deposit points',
    data: { faction: 53847, points: 50, amount: 50 }
  });
  assert.equal(ev, null);
});

test('parseVaultLogEntry handles 6736 Faction give money receive as withdrawal', () => {
  const ev = parseVaultLogEntry({
    logId: 'ghQNYNnExt8CXUJY1NOw',
    timestamp: 1797160427,
    logCode: 6736,
    title: 'Faction give money receive',
    data: { sender: 2959514, faction: 53847, money_given: 250000 }
  });
  assert.deepEqual(ev, {
    log_id: 'vault_ghQNYNnExt8CXUJY1NOw',
    timestamp: 1797160427,
    action_type: 'withdrawal',
    amount: 250000,
    balance_after: null
  });
});

test('parseVaultLogEntry handles 6738 Faction money balance change receive (deposit and withdrawal)', () => {
  const dep = parseVaultLogEntry({
    logId: 'P2FQLLB9LWBXHDEGGkmG',
    timestamp: 1796673777,
    logCode: 6738,
    title: 'Faction money balance change receive',
    data: { user: 3444137, faction: 53847, balance_before: 570496, balance_after: 60892489 }
  });
  assert.deepEqual(dep, {
    log_id: 'vault_P2FQLLB9LWBXHDEGGkmG',
    timestamp: 1796673777,
    action_type: 'deposit',
    amount: 60321993,
    balance_after: 60892489
  });

  const wdr = parseVaultLogEntry({
    logId: '6Hj16obHvcJ2yxjN1tYu',
    timestamp: 1797286901,
    logCode: 6738,
    title: 'Faction money balance change receive',
    data: { user: 3444137, faction: 53847, balance_before: 420654, balance_after: 0 }
  });
  assert.deepEqual(wdr, {
    log_id: 'vault_6Hj16obHvcJ2yxjN1tYu',
    timestamp: 1797286901,
    action_type: 'withdrawal',
    amount: 420654,
    balance_after: 0
  });
});

test('parseVaultLogEntry handles 6795 Faction payout money balance receive', () => {
  const ev = parseVaultLogEntry({
    logId: '6mVWYAObYJCwrI0s3CFd',
    timestamp: 1798335685,
    logCode: 6795,
    title: 'Faction payout money balance receive',
    data: {
      role: 'Looter',
      replay: 2641032,
      sender: 2408067,
      faction: 48221,
      scenario: 'Mob Mentality',
      percentage: 25,
      balance_before: 0,
      balance_after: 245000,
      balance_change: 245000
    }
  });
  assert.deepEqual(ev, {
    log_id: 'vault_6mVWYAObYJCwrI0s3CFd',
    timestamp: 1798335685,
    action_type: 'deposit',
    amount: 245000,
    balance_after: 245000
  });

  // Also test JSON string payload without balance_change and existing vault_ prefix
  const fallbackEv = parseVaultLogEntry({
    logId: 'vault_JsyJuPqIzgvQB8c6vSvq',
    timestamp: 1797181928,
    logCode: 6795,
    title: 'Faction payout money balance receive',
    data: JSON.stringify({ balance_before: 206454, balance_after: 420654 })
  });
  assert.deepEqual(fallbackEv, {
    log_id: 'vault_JsyJuPqIzgvQB8c6vSvq',
    timestamp: 1797181928,
    action_type: 'deposit',
    amount: 214200,
    balance_after: 420654
  });
});

test('TornApiService.fetchUserData reads v2_faction_money and survives v2 failure or null faction', async () => {
  const originalFetch = global.fetch;
  try {
    global.fetch = async (url) => {
      const headers = new Headers();
      if (url.includes('/v2/user/money')) {
        return {
          ok: true,
          headers,
          json: async () => ({ money: { faction: { money: 245000, points: 0 } } })
        };
      }
      if (url.includes('selections=log')) {
        return { ok: true, headers, json: async () => ({ log: {} }) };
      }
      if (url.includes('selections=attacks')) {
        return { ok: true, headers, json: async () => ({ attacks: {} }) };
      }
      if (url.includes('/faction/')) {
        return { ok: true, headers, json: async () => ({}) };
      }
      if (url.includes('selections=properties')) {
        return { ok: true, headers, json: async () => ({ properties: {} }) };
      }
      return {
        ok: true,
        headers,
        json: async () => ({ player_id: 4192781, networth: { vault: 0, wallet: 100 } })
      };
    };

    const resOk = await TornApiService.fetchUserData('VALID_TEST_KEY', null, 'test-user');
    assert.equal(resOk.isMock, false);
    assert.equal(resOk.data.v2_faction_money, 245000);

    // Non-fatal fallback when v2 fails or returns faction: null
    global.fetch = async (url) => {
      const headers = new Headers();
      if (url.includes('/v2/user/money')) {
        return { ok: false, status: 503, headers, json: async () => ({}) };
      }
      if (url.includes('selections=log')) {
        return { ok: true, headers, json: async () => ({ log: {} }) };
      }
      if (url.includes('selections=attacks')) {
        return { ok: true, headers, json: async () => ({ attacks: {} }) };
      }
      if (url.includes('/faction/')) {
        return { ok: true, headers, json: async () => ({}) };
      }
      if (url.includes('selections=properties')) {
        return { ok: true, headers, json: async () => ({ properties: {} }) };
      }
      return {
        ok: true,
        headers,
        json: async () => ({ player_id: 4192781, networth: { vault: 0, wallet: 100 } })
      };
    };

    const resFallback = await TornApiService.fetchUserData('VALID_TEST_KEY', null, 'test-user');
    assert.equal(resFallback.isMock, false);
    assert.equal(resFallback.data.v2_faction_money, null);
  } finally {
    global.fetch = originalFetch;
  }
});

test('SyncService.syncUser records 6795 vault logs and prefers non-negative v2_faction_money with summary fallback', async () => {
  const SyncService = require('../src/services/sync.service');
  const usersRepo = require('../src/repositories/users.repository');
  const logsRepo = require('../src/repositories/logs.repository');
  const warRepo = require('../src/repositories/war.repository');
  const vaultRepo = require('../src/repositories/vault.repository');
  const wealthRepo = require('../src/repositories/wealth.repository');
  const bankService = require('../src/services/bank.service');
  const addictionRepo = require('../src/repositories/addiction.repository');
  const transfersRepo = require('../src/repositories/transfers.repository');
  const propertiesRepo = require('../src/repositories/properties.repository');
  const budgetRepo = require('../src/repositories/budget.repository');
  const itemMarketService = require('../src/services/itemMarket.service');

  const backups = [];
  const stub = (obj, key, fn) => {
    backups.push([obj, key, obj[key]]);
    obj[key] = fn;
  };

  try {
    let insertedVaultBatch = null;
    const createdSnapshots = [];

    stub(usersRepo, 'getDecryptedTornApiKey', async () => 'VALID_TEST_KEY');
    stub(usersRepo, 'updateLastSyncedAt', async () => {});
    stub(logsRepo, 'getLatestLogTimestamp', async () => null);
    stub(logsRepo, 'insertArchivedLogsBatch', async () => 1);
    stub(warRepo, 'getLatestHitTimestamp', async () => null);
    stub(warRepo, 'insertWarHitsBatch', async () => 0);
    stub(vaultRepo, 'insertVaultLogsBatch', async (_uid, list) => {
      insertedVaultBatch = list;
      return list.length;
    });
    stub(vaultRepo, 'getVaultSummary', async () => ({ current_balance: 245000 }));
    stub(wealthRepo, 'createSnapshot', async (_uid, snap) => {
      createdSnapshots.push(snap);
      return snap;
    });
    stub(bankService, 'reconcileInvestmentFromSync', async () => {});
    stub(addictionRepo, 'upsertAddictionState', async () => {});
    stub(transfersRepo, 'getUncachedTransferPlayerIds', async () => []);
    stub(propertiesRepo, 'isPropertyCatalogStale', async () => false);
    stub(propertiesRepo, 'getPropertyCatalogMap', async () => new Map());
    stub(propertiesRepo, 'upsertUserPropertiesState', async () => {});
    stub(budgetRepo, 'isBankRatesStale', async () => false);
    stub(budgetRepo, 'upsertBankRateMeta', async () => {});
    stub(itemMarketService, 'refreshDailyMvIfNeeded', async () => ({ status: 'fresh', fetched: false }));

    // 1. Live v2_faction_money present + 6795 log in payload
    stub(TornApiService, 'fetchUserData', async () => ({
      isMock: false,
      data: {
        player_id: 4192781,
        v2_faction_money: 245000,
        networth: { wallet: 1000, bank: 2000, cayman: 0, vault: 999999, points: 0, piggybank: 0, stockmarket: 0, items: 0 },
        log: {
          '6mVWYAObYJCwrI0s3CFd': {
            timestamp: 1798335685,
            log: 6795,
            category: 'Faction',
            title: 'Faction payout money balance receive',
            data: { balance_before: 0, balance_after: 245000, balance_change: 245000 }
          }
        },
        attacks: {}
      }
    }));

    const res1 = await SyncService.syncUser('user-1');
    assert.equal(res1.stats.vault_logs_added, 1);
    assert.equal(insertedVaultBatch.length, 1);
    assert.equal(insertedVaultBatch[0].log_id, 'vault_6mVWYAObYJCwrI0s3CFd');
    assert.equal(insertedVaultBatch[0].action_type, 'deposit');
    assert.equal(insertedVaultBatch[0].amount, 245000);
    assert.equal(insertedVaultBatch[0].balance_after, 245000);
    assert.equal(createdSnapshots[0].faction_vault, 245000);

    // 2. Fallback to vaultRepo.getVaultSummary when v2_faction_money is null
    TornApiService.fetchUserData = async () => ({
      isMock: false,
      data: {
        player_id: 4192781,
        v2_faction_money: null,
        networth: { wallet: 1000, bank: 2000, cayman: 0, vault: 0, points: 0, piggybank: 0, stockmarket: 0, items: 0 },
        log: {},
        attacks: {}
      }
    });

    await SyncService.syncUser('user-1');
    assert.equal(createdSnapshots[1].faction_vault, 245000);
  } finally {
    for (const [obj, key, orig] of backups.reverse()) {
      obj[key] = orig;
    }
  }
});
