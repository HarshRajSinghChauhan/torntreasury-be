const tornApiService = require('./tornApi.service');
const wealthRepo = require('../repositories/wealth.repository');
const bankRepo = require('../repositories/bank.repository');
const muggingsRepo = require('../repositories/muggings.repository');
const logsRepo = require('../repositories/logs.repository');
const vaultRepo = require('../repositories/vault.repository');
const inventoryRepo = require('../repositories/inventory.repository');

// Common item ID to names in Torn City
const TORN_ITEM_NAMES = {
  180: { name: 'Beer', country: 'Torn City' },
  206: { name: 'Xanax', country: 'South Africa' },
  258: { name: 'Chamois Plushie', country: 'Switzerland' },
  260: { name: 'Jaguar Plushie', country: 'Mexico' },
  261: { name: 'Kitsune Plushie', country: 'Japan' },
  263: { name: 'Monkey Plushie', country: 'Argentina' },
  264: { name: 'Red Fox Plushie', country: 'United Kingdom' },
  266: { name: 'Nessie Plushie', country: 'United Kingdom' },
  268: { name: 'Heather', country: 'United Kingdom' },
  269: { name: 'African Violet', country: 'South Africa' },
  271: { name: 'Cherry Blossom', country: 'Japan' },
  272: { name: 'Peony', country: 'China' },
  273: { name: 'Ceibo Flower', country: 'Argentina' },
  274: { name: 'Edelweiss', country: 'Switzerland' },
  281: { name: 'Wolverine Plushie', country: 'Canada' },
  282: { name: 'Stingray Plushie', country: 'Cayman Islands' },
  384: { name: 'Camel Plushie', country: 'United Arab Emirates' },
  385: { name: 'Panda Plushie', country: 'China' },
  618: { name: 'Tribulus Omanense', country: 'United Arab Emirates' }
};

class SyncService {
  /**
   * Syncs data from Torn City API into PostgreSQL.
   */
  static async syncAll() {
    console.log('🔄 Initiating TornTreasury full synchronization...');
    const now = Math.floor(Date.now() / 1000);

    const apiResult = await tornApiService.fetchUserData();

    if (apiResult.isMock || !apiResult.data) {
      const latest = await wealthRepo.getLatestSnapshot();
      let updatedSnapshot;

      if (latest) {
        const pocket = parseFloat(latest.pocket_money) + Math.floor((Math.random() - 0.4) * 50000);
        const cayman = parseFloat(latest.cayman_bank);
        const vault = parseFloat(latest.faction_vault);
        const cityBank = parseFloat(latest.city_bank);
        const points = parseFloat(latest.points_value);
        const stocks = parseFloat(latest.stock_value) + Math.floor((Math.random() - 0.48) * 100000);
        const chips = parseFloat(latest.casino_chips);
        const items = parseFloat(latest.items_value || 0);
        const totalNetWorth = pocket + cityBank + cayman + vault + points + stocks + chips + items;

        updatedSnapshot = await wealthRepo.createSnapshot({
          timestamp: now,
          pocket_money: Math.max(0, pocket),
          city_bank: cityBank,
          cayman_bank: cayman,
          faction_vault: vault,
          points_value: points,
          casino_chips: chips,
          stock_value: Math.max(0, stocks),
          items_value: items,
          total_net_worth: totalNetWorth
        });
      }

      return {
        status: 'completed',
        mode: 'demo',
        message: 'Sync completed in Demo Mode. To view your live Torn data, enter your Torn API Key in the Settings menu or in torn-backend/.env.',
        synced_at: now,
        snapshot: updatedSnapshot
      };
    }

    const tornData = apiResult.data;
    const stats = {
      logs_processed: 0,
      muggings_added: 0,
      vault_logs_added: 0,
      inventory_updated: 0
    };

    // First process any new vault logs so vaultSummary is up to date
    const rawLogs = tornData.log || {};
    const archivedLogsToInsert = [];
    const muggingsToInsert = [];
    const vaultLogsToInsert = [];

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

      // Check for Mugging loss in log (Log 8156: "Attack mug receive")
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

      // Check for Outgoing Mug in log (Log 8155: "Attack mug")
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

      // Check for Faction transactions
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
      }

      // Check for Item purchases abroad (COGS Buy)
      if (titleLower.includes('abroad buy') || titleLower.includes('shop buy')) {
        const itemId = entry.data?.item || 0;
        const qty = parseInt(entry.data?.quantity || 0, 10);
        const costTotal = parseFloat(entry.data?.cost_total || (entry.data?.cost_each ? entry.data.cost_each * qty : 0));
        const itemInfo = TORN_ITEM_NAMES[itemId] || { name: `Item #${itemId}`, country: 'Overseas' };

        if (qty > 0 && costTotal > 0) {
          await inventoryRepo.upsertInventoryItem({
            item_id: itemId,
            item_name: itemInfo.name,
            country: itemInfo.country,
            qty_bought: qty,
            total_buy_cost: costTotal,
            qty_sold: 0,
            total_revenue: 0,
            fees_paid: 0
          });
          stats.inventory_updated++;
        }
      }

      // Check for Item Market / Bazaar sells (COGS Sell)
      if (titleLower.includes('market sell') || titleLower.includes('bazaar sell')) {
        const items = entry.data?.items || [];
        const costTotal = parseFloat(entry.data?.cost_total || 0);
        const fee = parseFloat(entry.data?.fee || 0);

        for (const it of items) {
          const itemId = it.id || 0;
          const qty = parseInt(it.qty || 0, 10);
          const itemInfo = TORN_ITEM_NAMES[itemId] || { name: `Item #${itemId}`, country: 'Overseas' };

          if (qty > 0 && costTotal > 0) {
            await inventoryRepo.upsertInventoryItem({
              item_id: itemId,
              item_name: itemInfo.name,
              country: itemInfo.country,
              qty_bought: 0,
              total_buy_cost: 0,
              qty_sold: qty,
              total_revenue: costTotal,
              fees_paid: fee
            });
            stats.inventory_updated++;
          }
        }
      }
    }

    if (archivedLogsToInsert.length > 0) {
      await logsRepo.insertArchivedLogsBatch(archivedLogsToInsert);
    }
    if (muggingsToInsert.length > 0) {
      stats.muggings_added = await muggingsRepo.insertMuggingsBatch(muggingsToInsert);
    }
    if (vaultLogsToInsert.length > 0) {
      stats.vault_logs_added = await vaultRepo.insertVaultLogsBatch(vaultLogsToInsert);
    }

    // Now get the current faction vault balance (accounting for personal tracked balance / anchors)
    const vaultSummary = await vaultRepo.getVaultSummary();

    // 1. Process and store asset snapshot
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
    // If networth.vault is reported by Torn > 0, use it; otherwise use personal tracked vault balance!
    const factionVault = parseFloat(networth.vault !== undefined && parseFloat(networth.vault) > 0 ? networth.vault : vaultSummary.current_balance);
    const pointsValue = parseFloat(networth.points !== undefined ? networth.points : (parseFloat(tornData.points || 0) * 45000));
    const casinoChips = parseFloat(networth.piggybank !== undefined ? networth.piggybank : (tornData.casino_chips || 0));
    const stockValue = parseFloat(networth.stockmarket !== undefined ? networth.stockmarket : (tornData.stock_networth || 0));
    const itemsValue = parseFloat(networth.items !== undefined ? networth.items : 0);
    const totalNetWorth = pocketMoney + cityBankAmount + caymanBank + factionVault + pointsValue + casinoChips + stockValue + itemsValue;

    const snapshot = await wealthRepo.createSnapshot({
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

    // Update City Bank investment record
    if (cityBankAmount > 0) {
      const maturity = now + cityBankTimeLeft;
      const durationDays = cityBankTimeLeft > 30 * 86400 ? 90 : (cityBankTimeLeft > 14 * 86400 ? 30 : (cityBankTimeLeft > 7 * 86400 ? 14 : 7));
      const interestRate = durationDays >= 90 ? 18.25 : (durationDays >= 30 ? 6.5 : (durationDays >= 14 ? 2.5 : 1.2));
      const expectedProfit = cityBankAmount * (interestRate / 100);

      await bankRepo.saveBankInvestment({
        started_timestamp: maturity - (durationDays * 86400),
        maturity_timestamp: maturity,
        duration_days: durationDays,
        principal: cityBankAmount,
        interest_rate: interestRate,
        expected_profit: expectedProfit,
        status: 'active'
      });
    }

    console.log('✅ Synchronization completed:', stats);

    return {
      status: 'completed',
      mode: 'live',
      synced_at: now,
      stats,
      snapshot
    };
  }
}

module.exports = SyncService;
