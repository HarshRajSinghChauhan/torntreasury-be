const tornApiService = require('./tornApi.service');
const usersRepo = require('../repositories/users.repository');
const wealthRepo = require('../repositories/wealth.repository');
const bankService = require('./bank.service');
const muggingsRepo = require('../repositories/muggings.repository');
const logsRepo = require('../repositories/logs.repository');
const vaultRepo = require('../repositories/vault.repository');
const caymanRepo = require('../repositories/cayman.repository');
const inventoryRepo = require('../repositories/inventory.repository');

class SyncService {
  /**
   * Syncs a single user's Torn City data into PostgreSQL using their stored Torn API key.
   */
  static async syncUser(userId, prefetchedApiKey = null) {
    if (!userId) {
      throw new Error('syncUser requires a valid userId');
    }

    const now = Math.floor(Date.now() / 1000);
    const apiKey = prefetchedApiKey || await usersRepo.getDecryptedTornApiKey(userId);

    if (!apiKey || apiKey === 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' || apiKey === 'YOUR_TORN_FULL_ACCESS_KEY') {
      return {
        status: 'skipped',
        mode: 'unconfigured',
        message: 'No Torn API Key configured for this user. Add your Torn API Key in Settings to start live synchronization.',
        synced_at: now
      };
    }

    console.log(`🔄 Syncing TornTreasury data for user ${userId}...`);
    const lastRegisteredTimestamp = await logsRepo.getLatestLogTimestamp(userId);
    const apiResult = await tornApiService.fetchUserData(apiKey, lastRegisteredTimestamp, userId);

    if (apiResult.isMock || !apiResult.data) {
      return {
        status: 'skipped',
        mode: 'unconfigured',
        message: apiResult.message || 'No live data returned.',
        synced_at: now
      };
    }

    const tornData = apiResult.data;
    const stats = {
      logs_processed: 0,
      muggings_added: 0,
      vault_logs_added: 0,
      cayman_logs_added: 0,
      inventory_updated: 0
    };

    const rawLogs = tornData.log || {};
    const archivedLogsToInsert = [];
    const muggingsToInsert = [];
    const vaultLogsToInsert = [];
    const caymanLogsToInsert = [];

    for (const [logId, entry] of Object.entries(rawLogs)) {
      stats.logs_processed++;
      archivedLogsToInsert.push({
        log_id: String(logId),
        timestamp: entry.timestamp,
        log_code: entry.log || 0,
        category: entry.category || 'General',
        title: entry.title || '',
        data_payload: entry.data || {}
      });

      const logCode = parseInt(entry.log, 10);
      const titleLower = (entry.title || '').toLowerCase();

      // Incoming mugging loss (Log 8156)
      if (logCode === 8156 || titleLower.includes('mug receive')) {
        const stolenAmount = parseFloat(entry.data?.money_mugged || entry.data?.amount || 0);
        const attackerId = entry.data?.attacker && entry.data?.attacker !== 0 ? parseInt(entry.data.attacker, 10) : null;
        const isStealth = Boolean(entry.data?.anonymous);
        const attackerName = isStealth
          ? 'Stealthed Mugger'
          : (attackerId ? `Player [${attackerId}]` : 'Anonymous Mugger');

        if (stolenAmount > 0) {
          muggingsToInsert.push({
            log_id: `log_mug_${logId}`,
            timestamp: entry.timestamp,
            is_incoming: true,
            target_id: attackerId,
            target_name: attackerName,
            amount: stolenAmount,
            is_stealth: isStealth
          });
        }
      }

      // Outgoing mugging win (Log 8155)
      if (logCode === 8155 || (titleLower.includes('attack mug') && !titleLower.includes('receive'))) {
        const wonAmount = parseFloat(entry.data?.money_mugged || entry.data?.amount || 0);
        const defenderId = entry.data?.defender && entry.data?.defender !== 0 ? parseInt(entry.data.defender, 10) : null;
        const defenderName = defenderId ? `Player [${defenderId}]` : 'Victim';

        if (wonAmount > 0) {
          muggingsToInsert.push({
            log_id: `log_mug_${logId}`,
            timestamp: entry.timestamp,
            is_incoming: false,
            target_id: defenderId,
            target_name: defenderName,
            amount: wonAmount,
            is_stealth: false
          });
        }
      }

      // Faction Vault transactions (6726, 6727, 6736, 6738)
      if (logCode === 6726 || titleLower.includes('faction deposit')) {
        const amount = parseFloat(entry.data?.money_deposited || entry.data?.money || entry.data?.amount || 0);
        if (amount > 0) {
          vaultLogsToInsert.push({
            log_id: `vault_${logId}`,
            timestamp: entry.timestamp,
            action_type: 'deposit',
            amount: amount,
            balance_after: null
          });
        }
      } else if (logCode === 6727 || titleLower.includes('faction withdraw')) {
        const amount = parseFloat(entry.data?.money_withdrawn || entry.data?.money || entry.data?.amount || 0);
        if (amount > 0) {
          vaultLogsToInsert.push({
            log_id: `vault_${logId}`,
            timestamp: entry.timestamp,
            action_type: 'withdrawal',
            amount: amount,
            balance_after: null
          });
        }
      } else if (logCode === 6736 || titleLower.includes('faction give money receive')) {
        const amount = parseFloat(entry.data?.money_given || entry.data?.money || entry.data?.amount || 0);
        if (amount > 0) {
          vaultLogsToInsert.push({
            log_id: `vault_${logId}`,
            timestamp: entry.timestamp,
            action_type: 'withdrawal',
            amount: amount,
            balance_after: null
          });
        }
      } else if (logCode === 6738 || titleLower.includes('faction money balance change receive')) {
        const balBefore = parseFloat(entry.data?.balance_before || 0);
        const balAfter = parseFloat(entry.data?.balance_after || 0);
        const diff = balAfter - balBefore;
        if (diff > 0) {
          vaultLogsToInsert.push({
            log_id: `vault_${logId}`,
            timestamp: entry.timestamp,
            action_type: 'deposit',
            amount: diff,
            balance_after: balAfter
          });
        } else if (diff < 0) {
          vaultLogsToInsert.push({
            log_id: `vault_${logId}`,
            timestamp: entry.timestamp,
            action_type: 'withdrawal',
            amount: Math.abs(diff),
            balance_after: balAfter
          });
        }
      }

      // Cayman Offshore Bank deposits & withdrawals (6010, 6011)
      if (logCode === 6010 || titleLower.includes('offshore bank deposit')) {
        const amount = parseFloat(entry.data?.deposited || entry.data?.money_deposited || entry.data?.amount || entry.data?.money || 0);
        const balanceAfter = entry.data?.balance !== undefined ? parseFloat(entry.data.balance) : null;
        if (amount > 0) {
          caymanLogsToInsert.push({
            log_id: `cayman_${logId}`,
            timestamp: entry.timestamp,
            action_type: 'deposit',
            amount,
            balance_after: balanceAfter
          });
        }
      } else if (logCode === 6011 || titleLower.includes('offshore bank withdraw')) {
        const amount = parseFloat(entry.data?.withdrawn || entry.data?.money_withdrawn || entry.data?.amount || entry.data?.money || 0);
        const balanceAfter = entry.data?.balance !== undefined ? parseFloat(entry.data.balance) : null;
        if (amount > 0) {
          caymanLogsToInsert.push({
            log_id: `cayman_${logId}`,
            timestamp: entry.timestamp,
            action_type: 'withdrawal',
            amount,
            balance_after: balanceAfter
          });
        }
      }
    }

    let insertedLogsCount = 0;
    if (archivedLogsToInsert.length > 0) {
      insertedLogsCount = await logsRepo.insertArchivedLogsBatch(userId, archivedLogsToInsert);
    }
    if (muggingsToInsert.length > 0) {
      stats.muggings_added = await muggingsRepo.insertMuggingsBatch(userId, muggingsToInsert);
    }
    if (vaultLogsToInsert.length > 0) {
      stats.vault_logs_added = await vaultRepo.insertVaultLogsBatch(userId, vaultLogsToInsert);
    }
    if (caymanLogsToInsert.length > 0) {
      stats.cayman_logs_added = await caymanRepo.insertCaymanLogsBatch(userId, caymanLogsToInsert);
    }

    const hasInventoryRelevantLogs = insertedLogsCount > 0 && archivedLogsToInsert.some((l) => {
      const t = (l.title || '').toLowerCase();
      const c = (l.category || '').toLowerCase();
      const code = parseInt(l.log_code, 10);
      return (
        t.includes('buy') ||
        t.includes('sell') ||
        c === 'trades' ||
        code === 4440 || code === 4441 || code === 4444 || code === 4445
      );
    });

    if (hasInventoryRelevantLogs) {
      try {
        stats.inventory_updated = await inventoryRepo.rebuildInventoryFromArchivedLogs(userId);
      } catch (invErr) {
        console.error(`Failed to rebuild inventory ledger for user ${userId}:`, invErr);
      }
    }

    const networth = tornData.networth || {};
    const pocketMoney = parseFloat(networth.wallet !== undefined ? networth.wallet : (tornData.money_onhand || 0));

    let cityBankAmount = 0;
    let cityBankTimeLeft = 0;
    if (typeof tornData.city_bank === 'object' && tornData.city_bank !== null) {
      cityBankAmount = parseFloat(tornData.city_bank.amount || 0);
      cityBankTimeLeft = parseInt(tornData.city_bank.time_left || 0, 10);
    } else if (networth.bank !== undefined) {
      cityBankAmount = parseFloat(networth.bank || 0);
    } else {
      cityBankAmount = parseFloat(tornData.city_bank || 0);
    }

    const caymanBank = parseFloat(networth.cayman !== undefined ? networth.cayman : (tornData.cayman_bank || 0));
    let factionVault = 0;
    if (networth.vault !== undefined && parseFloat(networth.vault) > 0) {
      factionVault = parseFloat(networth.vault);
    } else {
      const vaultSummary = await vaultRepo.getVaultSummary(userId);
      factionVault = parseFloat(vaultSummary.current_balance);
    }
    const pointsValue = parseFloat(networth.points !== undefined ? networth.points : (parseFloat(tornData.points || 0) * 45000));
    const casinoChips = parseFloat(networth.piggybank !== undefined ? networth.piggybank : (tornData.casino_chips || 0));
    const stockValue = parseFloat(networth.stockmarket !== undefined ? networth.stockmarket : (tornData.stock_networth || 0));
    const itemsValue = parseFloat(networth.items !== undefined ? networth.items : 0);
    const totalNetWorth = pocketMoney + cityBankAmount + caymanBank + factionVault + pointsValue + casinoChips + stockValue + itemsValue;

    const snapshot = await wealthRepo.createSnapshot(userId, {
      timestamp: now,
      pocket_money: pocketMoney,
      city_bank: cityBankAmount,
      cayman_bank: caymanBank,
      faction_vault: factionVault,
      points_value: pointsValue,
      casino_chips: casinoChips,
      stock_value: stockValue,
      items_value: itemsValue,
      total_net_worth: totalNetWorth
    });

    await bankService.reconcileInvestmentFromSync(userId, cityBankAmount, cityBankTimeLeft, now, {
      logsChanged: insertedLogsCount > 0
    });

    await usersRepo.updateLastSyncedAt(userId, now);
    console.log(`✅ Synchronization completed for user ${userId}:`, stats);

    return {
      status: 'completed',
      mode: 'live',
      synced_at: now,
      stats,
      snapshot
    };
  }

  /**
   * Syncs all users who have a Torn API key configured (called by background scheduler / cron).
   */
  static async syncAll() {
    const users = await usersRepo.getAllUsersWithTornKeys();
    console.log(`🔄 [Batch Sync] Syncing ${users.length} active user(s)...`);

    const results = [];
    for (const u of users) {
      try {
        const res = await this.syncUser(u.id, u.apiKey);
        results.push({ user_id: u.id, email: u.email, status: res.status, stats: res.stats });
      } catch (err) {
        console.error(`❌ [Batch Sync] Failed for user ${u.email}:`, err.message);
        results.push({ user_id: u.id, email: u.email, status: 'error', error: err.message });
      }
    }

    return {
      status: 'completed',
      users_synced: results.length,
      synced_at: Math.floor(Date.now() / 1000),
      results
    };
  }
}

module.exports = SyncService;
