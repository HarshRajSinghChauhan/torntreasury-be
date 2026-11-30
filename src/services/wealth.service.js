const wealthRepo = require('../repositories/wealth.repository');

class WealthService {
  static async getOverview(userId) {
    let latest = await wealthRepo.getLatestSnapshot(userId);

    if (!latest) {
      latest = {
        timestamp: Math.floor(Date.now() / 1000),
        pocket_money: 0,
        city_bank: 0,
        cayman_bank: 0,
        faction_vault: 0,
        points_value: 0,
        casino_chips: 0,
        stock_value: 0,
        items_value: 0,
        total_net_worth: 0
      };
    }

    const total = parseFloat(latest.total_net_worth) || 1;
    const breakdown = [
      { name: 'Item Inventory', amount: parseFloat(latest.items_value || 0), color: '#a855f7', percent: ((parseFloat(latest.items_value || 0) / total) * 100).toFixed(1) },
      { name: 'Cash on Hand', amount: parseFloat(latest.pocket_money || 0), color: '#22c55e', percent: ((parseFloat(latest.pocket_money || 0) / total) * 100).toFixed(1) },
      { name: 'City Bank', amount: parseFloat(latest.city_bank || 0), color: '#3b82f6', percent: ((parseFloat(latest.city_bank || 0) / total) * 100).toFixed(1) },
      { name: 'Points Value', amount: parseFloat(latest.points_value || 0), color: '#f59e0b', percent: ((parseFloat(latest.points_value || 0) / total) * 100).toFixed(1) },
      { name: 'Cayman Offshore', amount: parseFloat(latest.cayman_bank || 0), color: '#06b6d4', percent: ((parseFloat(latest.cayman_bank || 0) / total) * 100).toFixed(1) },
      { name: 'Faction Vault', amount: parseFloat(latest.faction_vault || 0), color: '#ec4899', percent: ((parseFloat(latest.faction_vault || 0) / total) * 100).toFixed(1) },
      { name: 'Stock Market', amount: parseFloat(latest.stock_value || 0), color: '#10b981', percent: ((parseFloat(latest.stock_value || 0) / total) * 100).toFixed(1) },
      { name: 'Casino Chips', amount: parseFloat(latest.casino_chips || 0), color: '#eab308', percent: ((parseFloat(latest.casino_chips || 0) / total) * 100).toFixed(1) }
    ];

    return {
      latest,
      breakdown,
      recorded_at: latest.recorded_at,
      timestamp: latest.timestamp
    };
  }

  static async getHistory(userId, limit = 30) {
    return await wealthRepo.getSnapshotHistory(userId, limit);
  }
}

module.exports = WealthService;
