const itemMarketService = require('../services/itemMarket.service');

async function getInventory(req, res, next) {
  try {
    const data = await itemMarketService.getInventoryOverview(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function refreshInventory(req, res, next) {
  try {
    const data = await itemMarketService.refreshUserInventory(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateItemLock(req, res, next) {
  try {
    const itemId = parseInt(req.params.itemId, 10);
    const lockedQty = req.body?.locked_qty;
    const data = await itemMarketService.updateItemLock(req.user.id, itemId, lockedQty);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateSettings(req, res, next) {
  try {
    const data = await itemMarketService.updateSettings(req.user.id, req.body || {});
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getItemHistory(req, res, next) {
  try {
    const days = parseInt(req.query.days, 10) || 90;
    const data = await itemMarketService.getItemPriceHistory(req.params.itemId, days);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getInventory,
  refreshInventory,
  updateItemLock,
  updateSettings,
  getItemHistory
};
