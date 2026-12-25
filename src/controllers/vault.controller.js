const vaultService = require('../services/vault.service');
const vaultRepo = require('../repositories/vault.repository');
const wealthRepo = require('../repositories/wealth.repository');
const { parsePaginationParams } = require('../utils/pagination');

async function getVault(req, res, next) {
  try {
    const { page, limit } = parsePaginationParams(req.query);
    const data = await vaultService.getVaultOverview({ userId: req.user.id, page, limit });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function setBalance(req, res, next) {
  try {
    const { balance } = req.body;
    if (balance === undefined || balance === null || isNaN(parseFloat(balance))) {
      return res.status(400).json({ success: false, error: 'Please provide a valid balance number.' });
    }

    const userId = req.user.id;
    const updatedSummary = await vaultRepo.setVaultBalance(userId, parseFloat(balance));

    const latest = await wealthRepo.getLatestSnapshot(userId);
    if (latest) {
      const oldVault = parseFloat(latest.faction_vault || 0);
      const newVault = updatedSummary.current_balance;
      const netDiff = newVault - oldVault;
      const newNetWorth = parseFloat(latest.total_net_worth || 0) + netDiff;

      await wealthRepo.createSnapshot(userId, {
        timestamp: Math.floor(Date.now() / 1000),
        pocket_money: parseFloat(latest.pocket_money || 0),
        city_bank: parseFloat(latest.city_bank || 0),
        cayman_bank: parseFloat(latest.cayman_bank || 0),
        faction_vault: newVault,
        points_value: parseFloat(latest.points_value || 0),
        casino_chips: parseFloat(latest.casino_chips || 0),
        stock_value: parseFloat(latest.stock_value || 0),
        items_value: parseFloat(latest.items_value || 0),
        total_net_worth: newNetWorth
      });
    }

    res.json({
      success: true,
      data: {
        message: 'Faction vault personal balance updated successfully!',
        summary: updatedSummary
      }
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getVault,
  setBalance
};
