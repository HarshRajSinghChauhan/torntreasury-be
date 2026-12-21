const tornApiService = require('./tornApi.service');
const usersRepo = require('../repositories/users.repository');
const wealthRepo = require('../repositories/wealth.repository');
const bankService = require('./bank.service');
const muggingsRepo = require('../repositories/muggings.repository');
const logsRepo = require('../repositories/logs.repository');
const vaultRepo = require('../repositories/vault.repository');
const caymanRepo = require('../repositories/cayman.repository');
const inventoryRepo = require('../repositories/inventory.repository');
const warRepo = require('../repositories/war.repository');
const addictionRepo = require('../repositories/addiction.repository');
const transfersRepo = require('../repositories/transfers.repository');
const propertiesRepo = require('../repositories/properties.repository');
const budgetRepo = require('../repositories/budget.repository');
const { resolvePropertyName } = require('../config/tornPropertiesCatalog');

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
    const [lastRegisteredTimestamp, lastAttackTimestamp] = await Promise.all([
      logsRepo.getLatestLogTimestamp(userId),
      warRepo.getLatestHitTimestamp(userId)
    ]);
    const apiResult = await tornApiService.fetchUserData(apiKey, lastRegisteredTimestamp, userId, lastAttackTimestamp);

    if (apiResult.isMock || !apiResult.data) {
      return {
        status: 'skipped',
        mode: 'unconfigured',
        message: apiResult.message || 'No live data returned.',
        synced_at: now
      };
    }

    const tornData = apiResult.data;

    // Extract faction addiction gain reduction & rehab discount before archiving drug logs
    const factionPerks = Array.isArray(tornData.faction_perks) ? tornData.faction_perks : [];
    let factionTolerationPct = 0;
    let rehabCostDiscountPct = 0;
    for (const perk of factionPerks) {
      const perkStr = String(perk);
      // Only "drug addiction gain reduction" reduces AP gained per drug; "mitigation and side effects" only reduces penalties
      if (/addiction\s+gain\s+reduction/i.test(perkStr) || /reduces?\s+drug\s+addiction(?:\s+gain)?\s+by/i.test(perkStr)) {
        const m = perkStr.match(/(\d+(?:\.\d+)?)%/);
        if (m) {
          factionTolerationPct += parseFloat(m[1]) || 0;
        }
      }
      const rm = perkStr.match(/(\d+(?:\.\d+)?)%\s*.*?rehab/i) || perkStr.match(/rehab.*?(\d+(?:\.\d+)?)%/i);
      if (rm) {
        rehabCostDiscountPct += parseFloat(rm[1]) || 0;
      }
    }
    factionTolerationPct = Math.min(50, Math.max(0, factionTolerationPct));
    rehabCostDiscountPct = Math.min(20, Math.max(0, rehabCostDiscountPct));

    const stats = {
      logs_processed: 0,
      muggings_added: 0,
      vault_logs_added: 0,
      cayman_logs_added: 0,
      war_hits_added: 0,
      inventory_updated: 0
    };

    const rawLogs = tornData.log || {};
    const archivedLogsToInsert = [];
    const muggingsToInsert = [];
    const vaultLogsToInsert = [];
    const caymanLogsToInsert = [];

    for (const [logId, entry] of Object.entries(rawLogs)) {
      stats.logs_processed++;
      const entryLogCode = parseInt(entry.log, 10) || 0;
      const isDrugLog = entry.category === 'Drugs' || (entryLogCode >= 2200 && entryLogCode <= 2299);
      const hasFactionOnLog = entry.data?.faction === undefined || Number(entry.data.faction) !== 0;

      archivedLogsToInsert.push({
        log_id: String(logId),
        timestamp: entry.timestamp,
        log_code: entryLogCode,
        category: entry.category || 'General',
        title: entry.title || '',
        data_payload: entry.data || {},
        applied_mitigation_pct: isDrugLog ? (hasFactionOnLog ? factionTolerationPct : 0) : null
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

    // Persist complete Torn attack & Ranked War telemetry
    const rawAttacks = tornData.attacks || {};
    const playerId = parseInt(tornData.player_id, 10) || 0;
    const warHitsToInsert = Object.entries(rawAttacks).map(([attackId, a]) => {
      const attackerId = a.attacker_id ? parseInt(a.attacker_id, 10) : null;
      const mods = a.modifiers || {};
      return {
        attack_id: attackId,
        attack_code: a.code || '',
        timestamp_started: a.timestamp_started || a.timestamp_ended || 0,
        timestamp_ended: a.timestamp_ended || a.timestamp_started || 0,
        is_outgoing: Boolean(playerId && attackerId === playerId),
        attacker_id: attackerId,
        attacker_name: a.attacker_name || '',
        attacker_faction_id: a.attacker_faction || 0,
        attacker_faction_name: a.attacker_factionname || '',
        defender_id: a.defender_id ? parseInt(a.defender_id, 10) : null,
        defender_name: a.defender_name || '',
        defender_faction_id: a.defender_faction || 0,
        defender_faction_name: a.defender_factionname || '',
        result: a.result || 'Attacked',
        is_ranked_war: Boolean(a.ranked_war),
        is_raid: Boolean(a.raid),
        is_stealth: Boolean(a.stealthed),
        chain: a.chain || 0,
        respect_gain: a.respect_gain !== undefined ? a.respect_gain : (a.respect || 0),
        respect_loss: a.respect_loss || 0,
        fair_fight: mods.fair_fight !== undefined ? mods.fair_fight : 1,
        war_modifier: mods.war !== undefined ? mods.war : 1,
        retaliation_modifier: mods.retaliation !== undefined ? mods.retaliation : 1,
        group_modifier: mods.group_attack !== undefined ? mods.group_attack : 1,
        overseas_modifier: mods.overseas !== undefined ? mods.overseas : 1,
        chain_bonus_modifier: mods.chain_bonus !== undefined ? mods.chain_bonus : 1
      };
    });

    if (warHitsToInsert.length > 0) {
      stats.war_hits_added = await warRepo.insertWarHitsBatch(userId, warHitsToInsert);
    }

    const factionData = tornData.faction_war_data;
    if (factionData) {
      const mergedWars = {
        ...(factionData.rankedwars || {}),
        ...(factionData.ranked_wars || {})
      };
      const userFactionId = parseInt(factionData.ID || tornData.faction?.faction_id, 10) || null;
      const warsToUpsert = Object.entries(mergedWars).map(([warId, rw]) => {
        const factionsMap = rw.factions || {};
        const factionIds = Object.keys(factionsMap).map((id) => parseInt(id, 10));
        const myFid = userFactionId && factionsMap[userFactionId] ? userFactionId : factionIds[0];
        const enemyFid = factionIds.find((id) => id !== myFid) || null;
        const myFaction = myFid ? factionsMap[myFid] : null;
        const enemyFaction = enemyFid ? factionsMap[enemyFid] : null;
        const warMeta = rw.war || {};

        return {
          war_id: warId,
          user_faction_id: myFid,
          user_faction_name: myFaction?.name || '',
          enemy_faction_id: enemyFid,
          enemy_faction_name: enemyFaction?.name || '',
          user_score: myFaction?.score || 0,
          enemy_score: enemyFaction?.score || 0,
          user_chain: myFaction?.chain || 0,
          enemy_chain: enemyFaction?.chain || 0,
          target_score: warMeta.target || 0,
          start_timestamp: warMeta.start || 0,
          end_timestamp: warMeta.end || 0,
          winner_faction_id: warMeta.winner || 0
        };
      });

      if (warsToUpsert.length > 0) {
        await warRepo.upsertRankedWarsBatch(userId, warsToUpsert);
      }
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

    // Persist live company job points, faction toleration %, and addiction mitigation merits
    try {
      const job = tornData.job || {};
      const companyType = parseInt(job.company_type, 10) || 0;
      const companiesJp = tornData.jobpoints?.companies || {};
      const companyEntry = companyType ? companiesJp[String(companyType)] : null;
      const companyJobPoints = parseInt(companyEntry?.jobpoints, 10) || 0;
      const companyName = job.company_name || companyEntry?.name || '';

      const meritLevel = parseInt(tornData.merits?.['Addiction Mitigation'], 10) || 0;
      const meritMitigationPct = meritLevel * 2;
      const lifetimeRehabs = parseInt(tornData.personalstats?.rehabs, 10) || 0;

      await addictionRepo.upsertAddictionState(userId, {
        company_name: companyName,
        company_type: companyType,
        company_job_points: companyJobPoints,
        faction_toleration_pct: factionTolerationPct,
        merit_mitigation_pct: meritMitigationPct,
        lifetime_rehabs: lifetimeRehabs,
        rehab_cost_discount_pct: rehabCostDiscountPct
      });
    } catch (addErr) {
      console.error(`Failed to update addiction state for user ${userId}:`, addErr.message);
    }

    // Resolve uncached player names for direct money transfers (4800 / 4810) safely within rate limits
    try {
      const uncachedIds = await transfersRepo.getUncachedTransferPlayerIds(userId, 10);
      if (uncachedIds.length > 0) {
        const resolved = [];
        for (const pid of uncachedIds) {
          const rl = tornApiService.getRateLimitStatus(userId);
          if (rl.remaining <= 20) break;
          const info = await tornApiService.fetchPlayerBasic(apiKey, pid, userId).catch(() => null);
          if (info) resolved.push(info);
        }
        if (resolved.length > 0) {
          await transfersRepo.upsertPlayerNames(resolved);
        }
      }
    } catch (transferNameErr) {
      console.error(`Failed to resolve transfer player names for user ${userId}:`, transferNameErr.message);
    }

    // Refresh Torn property catalog (cached up to 7 days) and persist user live property & unpaid fees state
    try {
      const catalogStale = await propertiesRepo.isPropertyCatalogStale(168);
      if (catalogStale) {
        const catalogEntries = await tornApiService.fetchPropertyCatalog(apiKey, userId).catch(() => []);
        if (catalogEntries.length > 0) {
          await propertiesRepo.upsertPropertyCatalog(catalogEntries);
        }
      }

      const catalogMap = await propertiesRepo.getPropertyCatalogMap();
      const rawProps = tornData.properties_data && typeof tornData.properties_data === 'object'
        ? tornData.properties_data
        : {};

      const normalizedProperties = Object.entries(rawProps).map(([propIdKey, prop]) => {
        const propId = parseInt(prop?.property_id ?? prop?.id ?? propIdKey, 10) || 0;
        const propType = parseInt(prop?.property_type ?? prop?.property?.id ?? 0, 10) || 0;
        const propName = resolvePropertyName(
          propType,
          catalogMap,
          typeof prop?.property === 'string' ? prop.property : prop?.property?.name
        );
        const baseDailyUpkeep = parseFloat(prop?.upkeep?.property ?? prop?.upkeep ?? 0) || 0;
        const staffCost = parseFloat(prop?.upkeep?.staff ?? prop?.staff_cost ?? 0) || 0;

        return {
          property_id: propId,
          property_type: propType,
          property_name: propName,
          owner_id: parseInt(prop?.owner_id ?? prop?.owner?.id ?? 0, 10) || null,
          status: prop?.status || null,
          happy: parseInt(prop?.happy, 10) || 0,
          upkeep: baseDailyUpkeep,
          staff_cost: staffCost,
          total_daily_upkeep: baseDailyUpkeep + staffCost,
          cost: parseFloat(prop?.cost ?? prop?.marketprice ?? 0) || 0,
          modifications: prop?.modifications || null,
          staff: prop?.staff || null,
          rented: prop?.rented || null,
          users_living: prop?.users_living || null
        };
      });

      const activePropId = parseInt(tornData.property_id, 10) || null;
      const activeMatch = normalizedProperties.find((p) => p.property_id === activePropId) || null;
      const activePropName = tornData.property
        ? String(tornData.property)
        : (activeMatch?.property_name || null);
      const unpaidFees = Math.abs(parseFloat(tornData.networth?.unpaidfees || 0)) || 0;

      await propertiesRepo.upsertUserPropertiesState(userId, {
        active_property_id: activePropId,
        active_property_name: activePropName,
        unpaid_fees: unpaidFees,
        properties_payload: normalizedProperties
      });
    } catch (propErr) {
      console.error(`Failed to update property state for user ${userId}:`, propErr.message);
    }

    // Persist live Torn City bank APR rates (cached 6h), Bank Interest merits, TCI stock block, and bank cap
    try {
      const bankMerits = Math.min(10, Math.max(0, parseInt(tornData.merits?.['Bank Interest'], 10) || 0));
      const companyType = parseInt(tornData.job?.company_type, 10) || 0;
      const companyRating = parseInt(tornData.job?.rating ?? tornData.company?.rating, 10) || 0;
      const bankCap = (companyType === 28 && companyRating >= 10) ? 3000000000 : 2000000000;

      const ratesStale = await budgetRepo.isBankRatesStale(userId, 6);
      let bankBaseRates = null;
      let hasTciStock = null;
      let ratesRefreshed = false;

      if (ratesStale) {
        const rl = tornApiService.getRateLimitStatus(userId);
        if (rl.remaining > 15) {
          bankBaseRates = await tornApiService.fetchBankRates(apiKey, userId).catch(() => null);
          if (bankBaseRates) ratesRefreshed = true;
        }
        const rl2 = tornApiService.getRateLimitStatus(userId);
        if (rl2.remaining > 15) {
          hasTciStock = await tornApiService.fetchUserTciStatus(apiKey, userId).catch(() => null);
        }
      }

      await budgetRepo.upsertBankRateMeta(userId, {
        bank_base_rates: bankBaseRates,
        bank_merits: bankMerits,
        has_tci_stock: hasTciStock,
        bank_cap: bankCap,
        rates_refreshed: ratesRefreshed
      });
    } catch (bankMetaErr) {
      console.error(`Failed to update bank rate metadata for user ${userId}:`, bankMetaErr.message);
    }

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
